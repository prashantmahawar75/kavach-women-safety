import { users, reports, unsafeZones, type User, type InsertUser, type Report, type InsertReport, type UnsafeZone, type InsertUnsafeZone } from "@shared/schema";
import { db } from "./db";
import { eq, desc, sql } from "drizzle-orm";
import { distanceMeters, reportRisk } from './safety';

export interface IStorage {
  // User operations
  getUser(id: string): Promise<User | undefined>;
  getUserById(id: string): Promise<User | undefined>;
  getUserByUsername(username: string): Promise<User | undefined>;
  createUser(user: InsertUser): Promise<User>;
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
  getZonesWithReportCounts(): Promise<(UnsafeZone & { safetyRating: number; riskScore: number })[]>;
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

  async createUser(insertUser: InsertUser): Promise<User> {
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
    await db.delete(users).where(eq(users.id, id));
  }

  async updateUserProfile(id: string, data: { fullName?: string; phone?: string; emergencyContact?: string }): Promise<User> {
    console.log('Storage: Updating user profile for ID:', id);
    console.log('Storage: Update data:', data);
    
    try {
      const [user] = await db.update(users)
        .set({
          fullName: data.fullName,
          phone: data.phone,
          emergencyContact: data.emergencyContact,
        })
        .where(eq(users.id, id))
        .returning();
      
      if (!user) {
        throw new Error('User not found or update failed');
      }
      
      console.log('Storage: Profile updated successfully:', user.id);
      return user;
    } catch (error) {
      console.error('Storage: Error updating user profile:', error);
      throw error;
    }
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
      const { password, ...safeUser } = row.user || { password: undefined };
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

  async getZonesWithReportCounts(): Promise<(UnsafeZone & { safetyRating: number; riskScore: number })[]> {
    const zones = await db.select().from(unsafeZones);
    const approved = await db.select().from(reports).where(eq(reports.status, 'approved'));
    return zones.map(zone => {
      const nearby = approved.filter(report => report.latitude && report.longitude &&
        distanceMeters(Number(zone.latitude), Number(zone.longitude), Number(report.latitude), Number(report.longitude)) <= (zone.radius || 100));
      const riskScore = Math.round(nearby.reduce((sum, report) => sum + reportRisk(report), 0) * 10) / 10;
      const reportCount = nearby.length;
      const riskLevel = riskScore >= 12 ? 'high' : riskScore >= 5 ? 'medium' : 'low';
      const safetyRating = Math.max(1, Math.min(5, Math.round((5 - riskScore / 5) * 10) / 10));
      return { ...zone, reportCount, riskLevel, riskScore, safetyRating };
    });
  }
}

export const storage = new DatabaseStorage();
