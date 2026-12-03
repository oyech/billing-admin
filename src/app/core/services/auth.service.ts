import { Injectable, signal, computed } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Router } from '@angular/router';
import { Observable, map, of } from 'rxjs';
import { environment } from '../../../environments/environment';
import { LoginResponse, UserProfile } from '../models';

@Injectable({
  providedIn: 'root'
})
export class AuthService {
  private readonly TOKEN_KEY = 'tares_auth_token';
  private readonly USER_KEY = 'tares_auth_user';

  private currentUserSignal = signal<UserProfile | null>(this.getStoredUser());
  private tokenSignal = signal<string | null>(this.getStoredToken());

  readonly currentUser = computed(() => this.currentUserSignal());
  readonly isAuthenticated = computed(() => !!this.tokenSignal());
  readonly isAdmin = computed(() => this.currentUserSignal()?.role === 'admin');

  constructor(
    private http: HttpClient,
    private router: Router
  ) {}

  login(credentials: { email: string; password: string }): Observable<LoginResponse> {
    const cleanUsername = credentials.email.trim();
    const params = new HttpParams()
      .set('username', `ilike.${cleanUsername}`)
      .set('active', 'eq.true')
      .set('select', 'id,username,display_name,role,active,user_tower_assignments(active,towers(id,name,code))');

    return this.http.get<any[]>(`${environment.apiUrl}/users`, { params }).pipe(
      map((rows: any[]): LoginResponse => {
        if (!rows || rows.length === 0) {
          throw new Error('Username tidak ditemukan atau akun tidak aktif.');
        }
        const user = rows[0];
        const activeAssign = (user.user_tower_assignments || []).find((a: any) => a.active);
        const mapped: LoginResponse = {
          access_token: `supabase-session-${user.id}`,
          token_type: 'bearer',
          role: user.role,
          user_id: user.id,
          email: user.username,
          full_name: user.display_name || user.username
        };
        this.setSession(mapped, activeAssign?.towers?.id || null, activeAssign?.towers?.name || null);
        return mapped;
      })
    );
  }

  logout(): void {
    localStorage.removeItem(this.TOKEN_KEY);
    localStorage.removeItem(this.USER_KEY);
    this.tokenSignal.set(null);
    this.currentUserSignal.set(null);
    this.router.navigate(['/login']);
  }

  getToken(): string | null {
    return this.tokenSignal();
  }

  fetchMe(): Observable<UserProfile> {
    const stored = this.currentUserSignal();
    if (!stored) {
      return of({
        id: '',
        email: '',
        full_name: '',
        role: 'petugas',
        active: false
      });
    }
    const params = new HttpParams()
      .set('id', `eq.${stored.id}`)
      .set('select', 'id,username,display_name,role,active,user_tower_assignments(active,towers(id,name,code))');

    return this.http.get<any[]>(`${environment.apiUrl}/users`, { params }).pipe(
      map((rows: any[]): UserProfile => {
        const user = rows?.[0];
        if (!user) return stored;
        const activeAssign = (user.user_tower_assignments || []).find((a: any) => a.active);
        const mapped: UserProfile = {
          id: user.id,
          email: user.username || '',
          full_name: user.display_name || user.username || '',
          role: user.role,
          active: user.active ?? true,
          assigned_tower_id: activeAssign?.towers?.id || null,
          assigned_tower_name: activeAssign?.towers?.name || null
        };
        this.currentUserSignal.set(mapped);
        localStorage.setItem(this.USER_KEY, JSON.stringify(mapped));
        return mapped;
      })
    );
  }

  private setSession(authResult: LoginResponse, towerId: string | null = null, towerName: string | null = null): void {
    localStorage.setItem(this.TOKEN_KEY, authResult.access_token);
    this.tokenSignal.set(authResult.access_token);

    const user: UserProfile = {
      id: authResult.user_id,
      email: authResult.email,
      full_name: authResult.full_name,
      role: authResult.role as 'admin' | 'petugas',
      active: true,
      assigned_tower_id: towerId,
      assigned_tower_name: towerName
    };
    localStorage.setItem(this.USER_KEY, JSON.stringify(user));
    this.currentUserSignal.set(user);
  }

  private getStoredToken(): string | null {
    return localStorage.getItem(this.TOKEN_KEY);
  }

  private getStoredUser(): UserProfile | null {
    const raw = localStorage.getItem(this.USER_KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
}
