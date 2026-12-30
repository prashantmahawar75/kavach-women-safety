import { users, reports, unsafeZones, type User, type InsertUser, type Report, type InsertReport, type UnsafeZone, type InsertUnsafeZone } from "@shared/schema";
import { db, pool } from "./db";
import { eq, desc, sql } from "drizzle-orm";
import { distanceMeters, reportRisk } from './safety';

export interface IStorage {
  // User operations
  getUser(id: string): Promise<User | undefined>;
  getUserById(id: string): Promise<User | undefined>;
  getUserByUsername(username: string): Promise<User | undefined>;
  createUser(user: InsertUser & {role:string}): Promise<User>;
  getAllUsers(): Promise<User[]>;
  deleteUser(id: string): Promise<void>;
  updateUserProfile(id: string, data: { fullName?: string; phone?: string; emergencyContact?: string }): Promise<User>;

  // Report operations
  createReport(report: InsertReport): Promise<Report>;
  getAllReports(): Promise<(Report & { user?: Omit<User, 'password'> })[]>;
  getUserReports(userId: string): Promise<Report[]>;
  getReport(id: string): Promise<Report | undefined>;
  deleteReport(id: string): Promise<void>;
  updateReportStatus(id: string, status: string): Promise<Report>;

  // Unsafe zone operations
  createUnsafeZone(zone: InsertUnsafeZone): Promise<UnsafeZone>;
  getAllUnsafeZones(): Promise<UnsafeZone[]>;
  updateZoneReportCount(zoneId: string, count: number): Promise<void>;
  deleteUnsafeZone(id: string): Promise<void>;
  getZonesWithReportCounts(): Promise<(UnsafeZone & { safetyRating: number|null; riskScore: number|null })[]>;
  createOrUpdateZone(data: { name: string; latitude: string; longitude: string; radius?: number }): Promise<UnsafeZone>;
}

export class DatabaseStorage implements IStorage {
  async getUser(id: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.id, id));
    return user;
  }

  async getUserByUsername(username: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.username, username));
    return user;
  }

  async createUser(insertUser: InsertUser & {role:string}): Promise<User> {
    const [user] = await db.insert(users).values(insertUser).returning();
    return user;
  }

  async getAllUsers(): Promise<User[]> {
    return await db.select().from(users).where(eq(users.role, 'user')).orderBy(desc(users.createdAt));
  }

  async getUserById(id: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.id, id));
    return user;
  }

  async deleteUser(id: string): Promise<void> {
    const c=await pool.connect();
    try { await c.query('BEGIN'); await c.query('SELECT pg_advisory_xact_lock(7142026)');
      const user=await c.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[id]);
      if(!user.rowCount) throw Object.assign(new Error('Account not found'),{status:404});
      // Do not erase legitimate ledger or safety history as a side effect.
      const active=await c.query("SELECT id FROM emergency_events WHERE (user_id=$1 OR helper_id=$1) AND status IN ('accepted','searching') UNION ALL SELECT id FROM help_bookings WHERE (user_id=$1 OR helper_id=$1) AND status IN ('accepted','searching')",[id]);
      if(active.rowCount) throw Object.assign(new Error('Resolve active safety requests before removing this account.'),{status:409});
      const history=await c.query("SELECT 1 FROM wallet_entries WHERE user_id=$1 UNION ALL SELECT 1 FROM emergency_events WHERE user_id=$1 OR helper_id=$1 UNION ALL SELECT 1 FROM help_bookings WHERE user_id=$1 OR helper_id=$1 UNION ALL SELECT 1 FROM emergency_offers WHERE helper_id=$1 UNION ALL SELECT 1 FROM help_offers WHERE helper_id=$1 UNION ALL SELECT 1 FROM emergency_messages WHERE recipient_id=$1 LIMIT 1",[id]);
      if(history.rowCount) throw Object.assign(new Error('This account has retained safety or financial records. Use the reviewed erasure process.'),{status:409});
      await c.query('UPDATE reports SET user_id=NULL WHERE user_id=$1',[id]);
      await c.query('DELETE FROM live_locations WHERE user_id=$1',[id]);await c.query('DELETE FROM help_inbox WHERE user_id=$1',[id]);await c.query('DELETE FROM helpers WHERE user_id=$1',[id]);await c.query('DELETE FROM wallets WHERE user_id=$1 AND balance=0',[id]);
      await c.query('DELETE FROM whatsapp_contacts WHERE user_id=$1',[id]);await c.query('DELETE FROM email_contacts WHERE user_id=$1',[id]);await c.query('DELETE FROM users WHERE id=$1',[id]);await c.query('COMMIT');
    }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
  }

  async updateUserProfile(id: string, data: { fullName?: string; phone?: string; emergencyContact?: string }): Promise<User> {
    const c=await pool.connect();
    try{await c.query('BEGIN');await c.query('SELECT pg_advisory_xact_lock(7142026)');
      const orig=(await c.query("SELECT emergency_contact FROM users WHERE id=$1 FOR UPDATE",[id])).rows[0];if(!orig)throw Error('Account not found');
      await c.query("UPDATE users SET full_name=COALESCE($2,full_name),phone=COALESCE($3,phone),emergency_contact=COALESCE($4,emergency_contact) WHERE id=$1",[id,data.fullName??null,data.phone??null,data.emergencyContact??null]);
      if(data.emergencyContact!==undefined&&data.emergencyContact!==orig.emergency_contact){
        await c.query("UPDATE emergency_events SET contact_consent=false,guardian_live_consent=false,contact_link_hash=NULL,contact_link_until=NULL WHERE user_id=$1 AND status IN ('searching','accepted')",[id]);
        await c.query("UPDATE emergency_messages SET status='cancelled',detail='Trusted contact changed',phone=NULL,message='' WHERE recipient_id=$1 AND purpose='guardian' AND status IN ('pending','leased')",[id]);
        await c.query("UPDATE email_contacts SET verified_at=NULL,opted_in=false,verify_hash=NULL,verify_until=NULL WHERE user_id=$1 AND kind='guardian'",[id]);
        await c.query("UPDATE whatsapp_contacts SET opted_in=false,verified_at=NULL,consent_id=NULL,invite_hash=NULL,invite_until=NULL,bsuid_digest=NULL WHERE user_id=$1",[id]);
        await c.query("UPDATE whatsapp_jobs SET link_hash=NULL,link_until=NULL,status=CASE WHEN status IN ('pending','retry') THEN 'cancelled' ELSE status END,detail=CASE WHEN status IN ('pending','retry') THEN 'Trusted contact changed.' ELSE detail END WHERE user_id=$1",[id]);
      }
      await c.query('COMMIT');
    }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
    const user=await this.getUserById(id);if(!user)throw Error('Account not found');return user;
  }

  async createReport(insertReport: InsertReport): Promise<Report> {
    const [report] = await db.insert(reports).values(insertReport).returning();
    return report;
  }

  async getAllReports(): Promise<(Report & { user?: Omit<User, 'password'> })[]> {
    const result = await db
      .select({
        report: reports,
        user: users,
      })
      .from(reports)
      .leftJoin(users, eq(reports.userId, users.id))
      .orderBy(desc(reports.createdAt));

    return result.map(row => {
      if(row.report.anonymous) return {...row.report,userId:null,user:undefined};
      const safeUser = row.user ? {id:row.user.id,username:row.user.username,fullName:row.user.fullName} : undefined;
      return { ...row.report, user: row.user ? safeUser as Omit<User, 'password'> : undefined };
    });
  }

  async getUserReports(userId: string): Promise<Report[]> {
    return await db.select().from(reports).where(eq(reports.userId, userId)).orderBy(desc(reports.createdAt));
  }

  async deleteReport(id: string): Promise<void> {
    await db.delete(reports).where(eq(reports.id, id));
  }

  async getReport(id: string): Promise<Report | undefined> {
    const [report] = await db.select().from(reports).where(eq(reports.id, id));
    return report;
  }

  async updateReportStatus(id: string, status: string): Promise<Report> {
    const [report] = await db.update(reports).set({ status }).where(eq(reports.id, id)).returning();
    return report;
  }

  async createUnsafeZone(insertZone: InsertUnsafeZone): Promise<UnsafeZone> {
    const [zone] = await db.insert(unsafeZones).values(insertZone).returning();
    return zone;
  }

  async getAllUnsafeZones(): Promise<UnsafeZone[]> {
    return await db.select().from(unsafeZones).orderBy(desc(unsafeZones.createdAt));
  }

  async updateZoneReportCount(zoneId: string, count: number): Promise<void> {
    let riskLevel = 'low';
    if (count >= 6) riskLevel = 'high';
    else if (count >= 3) riskLevel = 'medium';

    await db.update(unsafeZones)
      .set({ 
        reportCount: count, 
        riskLevel,
        updatedAt: new Date()
      })
      .where(eq(unsafeZones.id, zoneId));
  }

  async deleteUnsafeZone(id: string): Promise<void> {
    await db.delete(unsafeZones).where(eq(unsafeZones.id, id));
  }

  async createOrUpdateZone(data: { name: string; latitude: string; longitude: string; radius?: number }): Promise<UnsafeZone> {
    // Check if a zone already exists near this location
    const existingZones = await db.select().from(unsafeZones);
    
    for (const zone of existingZones) {
      if (distanceMeters(Number(zone.latitude), Number(zone.longitude), Number(data.latitude), Number(data.longitude)) <= Math.max(zone.radius || 100, data.radius || 100)) {
        return zone;
      }
    }
    
    // Create new zone
    const newZone = await this.createUnsafeZone({
      name: data.name,
      latitude: data.latitude,
      longitude: data.longitude,
      radius: data.radius || 100,
      reportCount: 0,
      riskLevel: 'low'
    });
    
    return newZone;
  }

  async getZonesWithReportCounts(): Promise<(UnsafeZone & { safetyRating: number|null; riskScore: number|null })[]> {
    const zones = await db.select().from(unsafeZones);
    const approved = await db.select().from(reports).where(eq(reports.status, 'approved'));
    return zones.map(zone => {
      const nearby = approved.filter(report => report.latitude!=null && report.longitude!=null &&
        distanceMeters(Number(zone.latitude), Number(zone.longitude), Number(report.latitude), Number(report.longitude)) <= (zone.radius || 100));
      const riskScore = Math.round(nearby.reduce((sum, report) => sum + reportRisk(report), 0) * 10) / 10;
      const reportCount = nearby.length;
      if(!reportCount)return {...zone,reportCount:0,riskLevel:'unknown',riskScore:null,safetyRating:null};
      const riskLevel = riskScore >= 12 ? 'high' : riskScore >= 5 ? 'medium' : 'low';
      const safetyRating = Math.max(1, Math.min(5, Math.round((5 - riskScore / 5) * 10) / 10));
      return { ...zone, reportCount, riskLevel, riskScore, safetyRating };
    });
  }
}

export const storage = new DatabaseStorage();
