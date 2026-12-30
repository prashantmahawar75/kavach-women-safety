export interface AuthUser {
  id: string;
  username: string;
  fullName?: string;
  phone?: string;
  emergencyContact?: string;
  role: 'user' | 'admin';
}

export interface LoginResponse {
  token: string;
  user: AuthUser;
}

export interface MapZone {
  id: string;
  name: string;
  latitude: string;
  longitude: string;
  reportCount: number;
  radius?: number;
  riskLevel: 'low' | 'medium' | 'high' | 'unknown';
}

export interface EmergencyData {
  latitude: number;
  longitude: number;
}
