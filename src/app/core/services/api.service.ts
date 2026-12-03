import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders, HttpParams } from '@angular/common/http';
import { Observable, forkJoin, map, of, switchMap } from 'rxjs';
import { environment } from '../../../environments/environment';
import {
  BackupItem,
  MeterReading,
  ReadingPeriod,
  ServerHealth,
  Tower,
  UserProfile
} from '../models';

@Injectable({
  providedIn: 'root'
})
export class ApiService {
  private baseUrl = environment.apiUrl;
  private oneDriveFnUrl = `${environment.supabaseUrl}/functions/v1/onedrive-photos`;

  constructor(private http: HttpClient) {}

  checkHealth(): Observable<ServerHealth> {
    return this.http.get<any[]>(`${this.baseUrl}/reading_periods?select=id&limit=1`).pipe(
      map(() => ({
        status: 'ok',
        app: 'TARES Supabase Cloud',
        time: new Date().toISOString(),
        database: 'postgresql (supabase)'
      }))
    );
  }

  // Periods
  getPeriods(): Observable<ReadingPeriod[]> {
    const params = new HttpParams()
      .set('select', 'id,period_month,status,opened_at,closed_at')
      .set('order', 'period_month.desc');
    return this.http.get<ReadingPeriod[]>(`${this.baseUrl}/reading_periods`, { params });
  }

  createPeriod(periodMonth: string): Observable<ReadingPeriod> {
    const now = new Date().toISOString();
    const newPeriod = {
      id: `period-${crypto.randomUUID().slice(0, 8)}`,
      period_month: periodMonth,
      status: 'open',
      opened_at: now,
      created_at: now,
      updated_at: now
    };
    const headers = new HttpHeaders({ Prefer: 'return=representation' });
    return this.http.post<ReadingPeriod[]>(`${this.baseUrl}/reading_periods`, newPeriod, { headers }).pipe(
      map(rows => rows[0] || newPeriod)
    );
  }

  closePeriod(periodId: string, _purgePhotos: boolean = false): Observable<any> {
    return this.http.patch(`${this.baseUrl}/reading_periods?id=eq.${periodId}`, {
      status: 'closed',
      closed_at: new Date().toISOString()
    });
  }

  deletePeriod(periodId: string): Observable<any> {
    return this.http
      .delete(`${this.baseUrl}/meter_readings?period_id=eq.${periodId}`)
      .pipe(switchMap(() => this.http.delete(`${this.baseUrl}/reading_periods?id=eq.${periodId}`)));
  }

  // Towers & Units
  getTowers(): Observable<Tower[]> {
    const params = new HttpParams()
      .set('active', 'eq.true')
      .set('select', 'id,name,code,active')
      .set('order', 'name.asc');
    return this.http.get<Tower[]>(`${this.baseUrl}/towers`, { params });
  }

  // Readings (Direct PostgREST join)
  getReadings(filters: {
    period_id?: string;
    tower?: string;
    tower_id?: string;
    meter_type?: string;
    unit_search?: string;
    verification_status?: string;
    limit?: number;
    offset?: number;
  }): Observable<MeterReading[]> {
    let params = new HttpParams()
      .set(
        'select',
        'id,period_id,meter_id,user_id,meter_value,previous_value,usage,reading_timestamp,ocr_value,verification_status,sync_status,notes,meters(id,meter_number,meter_type,multiplier,unit_of_measure,units(id,unit_number,floor,tower_id,towers(id,name,code))),users(display_name,username),reading_photos(id,file_path,original_filename)'
      )
      .set('order', 'reading_timestamp.desc')
      .set('limit', String(filters.limit || 5000));

    if (filters.period_id) {
      params = params.set('period_id', `eq.${filters.period_id}`);
    }
    if (filters.verification_status && filters.verification_status !== 'all') {
      params = params.set('verification_status', `eq.${filters.verification_status}`);
    }

    const pageSize = 1000;
    const firstHeaders = new HttpHeaders({
      'Range-Unit': 'items',
      Range: `0-${pageSize - 1}`,
      Prefer: 'count=exact'
    });

    return this.http.get<any[]>(`${this.baseUrl}/meter_readings`, {
      params,
      headers: firstHeaders,
      observe: 'response'
    }).pipe(
      switchMap(resp => {
        const firstRows = resp.body || [];
        const contentRange = resp.headers.get('content-range') || '';
        const totalMatch = contentRange.match(/\/(\d+)$/);
        const totalCount = totalMatch ? parseInt(totalMatch[1], 10) : firstRows.length;

        if (firstRows.length < pageSize || totalCount <= pageSize) {
          return of(firstRows);
        }

        const pageRequests: Observable<any[]>[] = [];
        for (let offset = pageSize; offset < totalCount; offset += pageSize) {
          const rangeHeaders = new HttpHeaders({
            'Range-Unit': 'items',
            Range: `${offset}-${offset + pageSize - 1}`
          });
          pageRequests.push(
            this.http.get<any[]>(`${this.baseUrl}/meter_readings`, {
              params,
              headers: rangeHeaders
            })
          );
        }

        return forkJoin(pageRequests).pipe(
          map(chunks => [firstRows, ...chunks].flat())
        );
      }),
      map(rows =>
        rows.map(r => this.mapSupabaseReading(r)).filter(item => {
          if (filters.tower && filters.tower !== 'all') {
            const t = filters.tower.toLowerCase();
            const matchTower =
              (item.tower_name || '').toLowerCase() === t ||
              (item.tower_code || '').toLowerCase() === t;
            if (!matchTower) return false;
          }
          if (filters.meter_type && filters.meter_type !== 'all') {
            const mt = filters.meter_type.toLowerCase();
            if (mt === 'electricity' || mt === 'electric' || mt === 'listrik') {
              if (!item.meter_type.toLowerCase().includes('elect') && !item.meter_type.toLowerCase().includes('listrik')) {
                return false;
              }
            } else if (mt === 'water' || mt === 'air') {
              if (!item.meter_type.toLowerCase().includes('water') && !item.meter_type.toLowerCase().includes('air')) {
                return false;
              }
            }
          }
          if (filters.unit_search) {
            const q = filters.unit_search.toLowerCase();
            if (
              !item.unit_number.toLowerCase().includes(q) &&
              !item.meter_number.toLowerCase().includes(q)
            ) {
              return false;
            }
          }
          return true;
        })
      )
    );
  }

  getReading(readingId: string): Observable<MeterReading> {
    const params = new HttpParams()
      .set('id', `eq.${readingId}`)
      .set(
        'select',
        'id,period_id,meter_id,user_id,meter_value,previous_value,usage,reading_timestamp,ocr_value,verification_status,sync_status,notes,meters(id,meter_number,meter_type,multiplier,unit_of_measure,units(id,unit_number,floor,tower_id,towers(id,name,code))),users(display_name,username),reading_photos(id,file_path,original_filename)'
      );
    return this.http.get<any[]>(`${this.baseUrl}/meter_readings`, { params }).pipe(
      map(rows => this.mapSupabaseReading(rows[0]))
    );
  }

  updateReading(readingId: string, data: {
    meter_value?: number;
    notes?: string;
    reason?: string;
    verification_status?: string;
  }): Observable<MeterReading> {
    const patchBody: any = {
      updated_at: new Date().toISOString()
    };
    if (data.meter_value !== undefined) patchBody.meter_value = data.meter_value;
    if (data.notes !== undefined) patchBody.notes = data.notes;
    if (data.verification_status !== undefined) patchBody.verification_status = data.verification_status;

    const headers = new HttpHeaders({ Prefer: 'return=representation' });
    return this.http
      .patch<any[]>(`${this.baseUrl}/meter_readings?id=eq.${readingId}`, patchBody, { headers })
      .pipe(switchMap(() => this.getReading(readingId)));
  }

  // Reports (client-side fallback CSV/empty blob if called)
  downloadPdf(_periodId?: string, _towerId?: string): Observable<Blob> {
    return of(new Blob(['Laporan PDF tersedia melalui export browser (Print).'], { type: 'text/plain' }));
  }

  downloadExcel(periodId?: string, towerId?: string): Observable<Blob> {
    return this.getReadings({ period_id: periodId, tower: towerId }).pipe(
      map(rows => {
        const header = 'Unit,Tower,Jenis,No Meter,Stand Awal,Stand Akhir,Pemakaian,Status,Waktu\n';
        const csvRows = rows.map(r =>
          `"${r.unit_number}","${r.tower_name || ''}","${r.meter_type}","${r.meter_number}",${r.previous_value ?? ''},${r.meter_value},${r.usage ?? ''},"${r.verification_status}","${r.reading_timestamp}"`
        );
        return new Blob([header + csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
      })
    );
  }

  // Backups (managed automatically by Supabase)
  getBackups(): Observable<BackupItem[]> {
    return of([]);
  }

  triggerBackup(): Observable<any> {
    return of({ status: 'ok', message: 'Database dikelola otomatis oleh Supabase Cloud.' });
  }

  // Users & Officers
  getUsers(): Observable<UserProfile[]> {
    const params = new HttpParams()
      .set('select', 'id,username,display_name,role,active,created_at,user_tower_assignments(active,towers(id,name,code))')
      .set('order', 'username.asc');

    return this.http.get<any[]>(`${this.baseUrl}/users`, { params }).pipe(
      map(users =>
        users.map(u => {
          const activeAssign = (u.user_tower_assignments || []).find((a: any) => a.active);
          return {
            ...u,
            email: u.username || '',
            full_name: u.display_name || u.username || '',
            assigned_tower_id: activeAssign?.towers?.id || null,
            assigned_tower_name: activeAssign?.towers?.name || null
          };
        })
      )
    );
  }

  createUser(userData: {
    email: string;
    password: string;
    full_name: string;
    role: string;
    tower_id?: string;
  }): Observable<UserProfile> {
    const newId = crypto.randomUUID();
    const payload = {
      id: newId,
      username: userData.email,
      display_name: userData.full_name,
      password_hash: userData.password,
      role: userData.role,
      active: true
    };
    const headers = new HttpHeaders({ Prefer: 'return=representation' });
    return this.http.post<any[]>(`${this.baseUrl}/users`, payload, { headers }).pipe(
      switchMap(rows => {
        const created = rows[0] || payload;
        if (userData.tower_id) {
          return this.assignTower(newId, userData.tower_id).pipe(map(() => created));
        }
        return of(created);
      }),
      map(u => ({
        ...u,
        email: u.username || userData.email,
        full_name: u.display_name || userData.full_name,
        role: (u.role || userData.role) as 'admin' | 'petugas',
        active: true
      }))
    );
  }

  assignTower(userId: string, towerId: string): Observable<any> {
    return this.http
      .patch(`${this.baseUrl}/user_tower_assignments?user_id=eq.${userId}`, { active: false })
      .pipe(
        switchMap(() =>
          this.http.post(`${this.baseUrl}/user_tower_assignments`, {
            id: crypto.randomUUID(),
            user_id: userId,
            tower_id: towerId,
            active: true,
            assigned_at: new Date().toISOString()
          })
        )
      );
  }

  // Photos (via Supabase Edge Function OneDrive)
  getPhotoUrl(filenameOrId: string): string {
    if (!filenameOrId) return '';
    if (filenameOrId.startsWith('http://') || filenameOrId.startsWith('https://')) return filenameOrId;
    if (filenameOrId.startsWith('onedrive://')) {
      return `${this.oneDriveFnUrl}?file_path=${encodeURIComponent(filenameOrId)}`;
    }
    return `${this.oneDriveFnUrl}?reading_id=${encodeURIComponent(filenameOrId)}`;
  }

  private mapSupabaseReading(r: any): MeterReading {
    const meter = r?.meters || {};
    const unit = meter?.units || {};
    const tower = unit?.towers || {};
    const photos: any[] = r?.reading_photos || [];
    const latestPhoto = photos[0];
    const hasPhoto = photos.length > 0;

    return {
      id: r.id,
      period_id: r.period_id,
      meter_id: r.meter_id,
      meter_number: meter.meter_number || '-',
      unit_number: unit.unit_number || '-',
      tower_name: tower.name || '',
      tower_code: tower.code || '',
      floor: unit.floor || '',
      meter_type: meter.meter_type || 'electricity',
      multiplier: meter.multiplier ?? 1,
      unit_of_measure: meter.unit_of_measure || 'kWh',
      previous_value: r.previous_value,
      meter_value: r.meter_value ?? 0,
      usage: r.usage,
      reading_timestamp: r.reading_timestamp,
      ocr_value: r.ocr_value,
      verification_status: r.verification_status || 'pending_verification',
      sync_status: r.sync_status || 'synced',
      notes: r.notes,
      officer_name: r.users?.display_name || r.users?.username || null,
      recorded_by: r.users?.display_name || r.users?.username || null,
      user_id: r.user_id,
      photo_filename: latestPhoto?.original_filename || null,
      photo_url: hasPhoto ? this.getPhotoUrl(latestPhoto.file_path || r.id) : null,
      has_photo: hasPhoto
    };
  }
}
