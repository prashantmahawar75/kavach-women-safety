import {registerTwilioCallbacks} from './twilio-callbacks';
import {registerTwilioTest} from './twilio-test-route';
import {registerWhatsAppRoutes} from './whatsapp';
import {registerVoiceCallbacks} from './voice-callbacks';
import {registerEmailFallback} from './email-fallback';
import { registerTrackingRoutes } from './tracking';
import { registerEmergencyRoutes } from './emergencies';
import type { Express, Request, Response, NextFunction } from "express";
import { createServer, type Server } from "http";
import { storage } from "./storage";
import {contactDetails} from "../shared/validation";
import {pool} from "./db";
import {createHash,randomUUID} from "node:crypto";
import { insertUserSchema, insertReportSchema, insertUnsafeZoneSchema } from "@shared/schema";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { registerHelpRoutes } from './help';
import { distanceMeters, reviewCue } from './safety';

const JWT_SECRET: string = process.env.JWT_SECRET || '';
if (JWT_SECRET.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');

// Extend Express Request type
interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
    username: string;
    role: string;
    claims?: any;
  };
}

// Middleware to verify JWT token
const cookieName='kavach_session';
const browserSession=(req:Request,res:Response,token:string,admin=false)=>{
 if(req.get('X-Kavach-Browser')!=='1')return token;
 res.cookie(cookieName,token,{httpOnly:true,secure:process.env.NODE_ENV==='production'||!!process.env.VERCEL,sameSite:'strict',path:'/api',maxAge:(admin?1:12)*3600000});
 return 'cookie'; // Opaque client hint, not a credential.
};
const authenticateToken = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const authHeader = req.headers['authorization'];
  let token = typeof authHeader==='string' ? /^Bearer ([^\s]+)$/i.exec(authHeader)?.[1] : undefined;
  if(authHeader===undefined && req.get('X-Kavach-Browser')==='1'){
    const origin=req.get('origin');if(origin){let valid=false;try{valid=new URL(origin).host===req.get('host');}catch{}if(!valid)return res.status(403).json({message:'Request origin does not match'});}
    token=/(?:^|;\s*)kavach_session=([^;]+)/.exec(req.get('cookie')||'')?.[1];
  }

  if (!token) {
    return res.status(401).json({ message: 'Access token required' });
  }

  jwt.verify(token, JWT_SECRET, {algorithms:['HS256']}, async (err: any, user: any) => {
    if (err) {
      return res.status(403).json({ message: 'Invalid token' });
    }
    try {
      const tokenKey=createHash('sha256').update(token!).digest('hex');
      if((await pool.query("SELECT 1 FROM revoked_sessions WHERE token_key=$1 AND expires_at>now()",[tokenKey])).rowCount)return res.status(401).json({message:'Session ended'});
      res.locals.tokenKey=tokenKey;res.locals.expiresAt=user.exp;
      if(user.id!=='admin'){const live=await storage.getUserById(user.id);if(!live||live.role!==user.role){return res.status(401).json({message:'Session ended'});}}
      else if(user.username!==process.env.ADMIN_USERNAME) return res.status(401).json({message:'Session ended'});
    }catch{return res.status(503).json({message:'Account check unavailable'});}
    req.user = user;
    next();
  });
};

// Admin only middleware
const requireAdmin = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ message: 'Admin access required' });
  }
  next();
};

export async function registerRoutes(app: Express): Promise<Server> {
  await pool.query("CREATE TABLE IF NOT EXISTS revoked_sessions(token_key text PRIMARY KEY,expires_at timestamptz NOT NULL)");
  await pool.query("CREATE TABLE IF NOT EXISTS auth_attempt_windows(key text PRIMARY KEY, hits integer NOT NULL, expires_at timestamptz NOT NULL)");
  app.use('/api',(_req,res,next)=>{res.set('Cache-Control','no-store');next();});
  const authLimit=async(req:Request,res:Response,next:NextFunction)=>{
    try{
      const who=String(req.body?.username||'').slice(0,64).toLowerCase(),ip=req.socket.remoteAddress||'unknown';
      const keys=[['account:'+who,20],['source:'+ip,200]] as const;
      for (const [scope,limit] of keys) {
        const key=createHash('sha256').update(JWT_SECRET+':'+req.path+':'+scope).digest('hex');
        const r=await pool.query("INSERT INTO auth_attempt_windows(key,hits,expires_at) VALUES($1,1,now()+interval '10 minutes') ON CONFLICT(key) DO UPDATE SET hits=CASE WHEN auth_attempt_windows.expires_at<=now() THEN 1 ELSE auth_attempt_windows.hits+1 END,expires_at=CASE WHEN auth_attempt_windows.expires_at<=now() THEN excluded.expires_at ELSE auth_attempt_windows.expires_at END RETURNING hits",[key]);
        if(r.rows[0].hits>limit){res.set('Retry-After','600').status(429).json({message:'Too many attempts. Try again later.'});return;}
      }
      if(Math.random()<0.02)await pool.query('DELETE FROM auth_attempt_windows WHERE expires_at<now()');
      next();
    }catch{res.status(503).json({message:'Sign-in temporarily unavailable'});}
  };

  // Auth routes
  app.post('/api/auth/login', authLimit, async (req, res) => {
    try {
      const { username, password } = req.body;

      if (typeof username!=='string'||typeof password!=='string'||!username||!password||username.length>64||password.length>256) {
        return res.status(400).json({ message: 'Username and password required' });
      }

      // Admin credentials are configured only through server environment variables.
      if (process.env.ADMIN_USERNAME && username === process.env.ADMIN_USERNAME &&
          process.env.ADMIN_PASSWORD_HASH && await bcrypt.compare(password, process.env.ADMIN_PASSWORD_HASH)) {
        const token = jwt.sign(
          { id: 'admin', username, role: 'admin' },
          JWT_SECRET,
          { expiresIn: '1h',jwtid:randomUUID() }
        );

        return res.json({
          token:browserSession(req,res,token,true),
          user: { id: 'admin', username, role: 'admin', fullName: 'Admin' }
        });
      }

      // Regular user authentication
      const user = await storage.getUserByUsername(username);
      if (!user) {
        return res.status(401).json({ message: 'Invalid credentials' });
      }

      const isValidPassword = await bcrypt.compare(password, user.password);
      if (!isValidPassword) {
        return res.status(401).json({ message: 'Invalid credentials' });
      }

      const token = jwt.sign(
        { id: user.id, username: user.username, role: user.role },
        JWT_SECRET,
        { expiresIn: '12h',jwtid:randomUUID() }
      );

      res.json({
        token:browserSession(req,res,token),
        user: {
          id: user.id,
          username: user.username,
          fullName: user.fullName,
          role: user.role
        }
      });
    } catch (error) {
      console.error('Login unavailable');
      res.status(500).json({ message: 'Internal server error' });
    }
  });

  app.post('/api/auth/signup', authLimit, async (req, res) => {
    try {
      const userData = insertUserSchema.parse(req.body);

      // Check if username already exists
      const existingUser = await storage.getUserByUsername(userData.username);
      if (existingUser) {
        return res.status(400).json({ message: 'Username already exists' });
      }

      // Hash password
      const hashedPassword = await bcrypt.hash(userData.password, 10);

      const user = await storage.createUser({
        ...userData,
        password: hashedPassword,
        role: 'user'
      });

      const token = jwt.sign(
        { id: user.id, username: user.username, role: user.role },
        JWT_SECRET,
        { expiresIn: '12h',jwtid:randomUUID() }
      );

      res.status(201).json({
        token:browserSession(req,res,token),
        user: {
          id: user.id,
          username: user.username,
          fullName: user.fullName,
          role: user.role
        }
      });
    } catch (error) {
      if(error instanceof z.ZodError)return res.status(400).json({message:error.issues[0]?.message||'Invalid sign-up details'});
      console.error('Signup failed');
      res.status(500).json({ message: 'Internal server error' });
    }
  });

  app.post('/api/auth/logout',authenticateToken,async(_req,res)=>{
    try{await pool.query("INSERT INTO revoked_sessions(token_key,expires_at) VALUES($1,to_timestamp($2)) ON CONFLICT DO NOTHING",[res.locals.tokenKey,res.locals.expiresAt]);await pool.query("DELETE FROM revoked_sessions WHERE expires_at<=now()");res.clearCookie(cookieName,{path:'/api',httpOnly:true,sameSite:'strict',secure:process.env.NODE_ENV==='production'||!!process.env.VERCEL});res.sendStatus(204);}
    catch{res.status(503).json({message:'Sign-out could not be confirmed. Please retry.'});}
  });
  app.get('/api/auth/me', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (req.user?.id === 'admin') {
        // Return admin user info
        return res.json({
          id: 'admin',
          username: process.env.ADMIN_USERNAME,
          fullName: 'Admin',
          role: 'admin'
        });
      }

      const user = await storage.getUserById(req.user?.id || '');
      if (!user) {
        return res.status(404).json({ message: 'User not found' });
      }

      res.json({
        id: user.id,
        username: user.username,
        fullName: user.fullName,
        phone: user.phone,
        emergencyContact: user.emergencyContact,
        role: user.role
      });
    } catch (error) {
      console.error('Auth me error:', error);
      res.status(500).json({ message: 'Internal server error' });
    }
  });

  app.put('/api/auth/profile', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
    try {

      if (req.user?.id === 'admin') {
        return res.status(400).json({ message: 'Admin profile cannot be updated' });
      }

      const { fullName, phone, emergencyContact } = contactDetails.parse(req.body);

      if (!fullName || !phone || !emergencyContact) {
        return res.status(400).json({ message: 'All fields are required' });
      }

      // Validate user exists
      const existingUser = await storage.getUserById(req.user?.id || '');
      if (!existingUser) {
        return res.status(404).json({ message: 'User not found' });
      }
      const updatedUser = await storage.updateUserProfile(req.user?.id || '', {
        fullName,
        phone,
        emergencyContact
      });
      res.json({
        id: updatedUser.id,
        username: updatedUser.username,
        fullName: updatedUser.fullName,
        phone: updatedUser.phone,
        emergencyContact: updatedUser.emergencyContact,
        role: updatedUser.role
      });
    } catch (error) {
      if(error instanceof z.ZodError)return res.status(400).json({message:error.issues[0]?.message});
      res.status(500).json({message:'Unable to update profile'});
    }
  });

  // Reports routes
  app.post('/api/reports', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const reportData = insertReportSchema.parse({
        ...req.body,
        status: 'pending',
        userId: req.user?.id
      });

      const report = await storage.createReport(reportData);
      res.status(201).json(report);
    } catch (error) {
      if(error instanceof z.ZodError)return res.status(400).json({message:'Check the report location, incident type and date including timezone.'});
      console.error('Report creation failed');
      res.status(500).json({ message: 'Internal server error' });
    }
  });

  app.get('/api/reports', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (req.user?.role === 'admin') {
        const reports = await storage.getAllReports();
        res.json(reports.map(report => ({ ...report, reviewCue: reviewCue(report.description, report.incidentType) })));
      } else {
        const reports = await storage.getUserReports(req.user?.id || '');
        res.json(reports);
      }
    } catch (error) {
      console.error('Get reports error:', error);
      res.status(500).json({ message: 'Internal server error' });
    }
  });

  app.delete('/api/reports/:id', authenticateToken, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
    try {
      await storage.deleteReport(req.params.id);
      res.status(204).send();
    } catch (error) {
      console.error('Delete report error:', error);
      res.status(500).json({ message: 'Internal server error' });
    }
  });

  app.patch('/api/reports/:id/status', authenticateToken, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { status } = req.body;
      if (!['rejected', 'resolved'].includes(status)) return res.status(400).json({ message: 'Invalid status' });
      if (!await storage.getReport(req.params.id)) return res.status(404).json({ message: 'Report not found' });
      await storage.updateReportStatus(req.params.id, status);
      res.status(204).send();
    } catch (error) {
      console.error('Update report status error:', error);
      res.status(500).json({ message: 'Internal server error' });
    }
  });

  app.patch('/api/reports/:id/approve', authenticateToken, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
    const c=await pool.connect();
    try{await c.query('BEGIN');await c.query('SELECT pg_advisory_xact_lock(7142027)');
      const row=(await c.query('SELECT * FROM reports WHERE id=$1 FOR UPDATE',[req.params.id])).rows[0];
      if(!row||row.status!=='pending'){await c.query('ROLLBACK');return res.status(row?409:404).json({message:row?'Only pending reports can be approved':'Report not found'});}
      if(row.latitude!=null&&row.longitude!=null){
       const lat=Number(row.latitude),lng=Number(row.longitude);
       const zones=(await c.query('SELECT latitude,longitude,radius FROM unsafe_zones')).rows;
       if(!zones.some(z=>distanceMeters(+z.latitude,+z.longitude,lat,lng)<=Math.max(100,z.radius||100))){
        // A public incident area must not identify an anonymous doorstep.
        const a=row.anonymous?+lat.toFixed(2):lat,b=row.anonymous?+lng.toFixed(2):lng;
        await c.query('INSERT INTO unsafe_zones(name,latitude,longitude,radius) VALUES($1,$2,$3,$4)',[row.incident_type+' area',a,b,row.anonymous?1000:100]);}
      }
      await c.query("UPDATE reports SET status='approved' WHERE id=$1",[row.id]);await c.query('COMMIT');res.json({id:row.id,status:'approved'});
    }catch{await c.query('ROLLBACK');res.status(500).json({message:'Approval was not saved. Please try again.'});}finally{c.release();}
  });

  app.get('/api/operations/dispatch',authenticateToken,requireAdmin,async(_req,res)=>{
    try{const r=await pool.query("SELECT purpose,channel,status,count(*)::int AS count,round(extract(epoch FROM now()-min(created_at)))::int AS oldest_seconds FROM emergency_messages WHERE created_at>now()-interval '24 hours' GROUP BY purpose,channel,status ORDER BY purpose,channel,status");
    res.json({windowHours:24,groups:r.rows});}catch{res.status(503).json({message:'Dispatch metrics unavailable'});}
  });
  // Users routes (admin only)
  app.get('/api/users', authenticateToken, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const users = await storage.getAllUsers();
      res.json(users.map(({id,username,fullName,phone,role,createdAt})=>({id,username,fullName,phone,role,createdAt})));
    } catch (error) {
      console.error('Get users error:', error);
      res.status(500).json({ message: 'Internal server error' });
    }
  });

  app.delete('/api/users/:id', authenticateToken, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
    try {
      await storage.deleteUser(req.params.id);
      res.status(204).send();
    } catch (error) {
      if(error instanceof Error && 'status' in error) return res.status(Number(error.status)).json({message:error.message});
      console.error('Account deletion failed');
      res.status(500).json({ message: 'Internal server error' });
    }
  });

  // Unsafe zones routes
  app.get('/api/zones', async (req, res) => {
    try {
      const zones = await storage.getZonesWithReportCounts();
      res.json(zones.map(z=>({...z,latitude:Number(z.latitude).toFixed(2),longitude:Number(z.longitude).toFixed(2),radius:Math.max(1000,z.radius||1000)})));
    } catch (error) {
      console.error('Get zones error:', error);
      res.status(500).json({ message: 'Internal server error' });
    }
  });

  app.post('/api/zones', authenticateToken, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const zoneData = insertUnsafeZoneSchema.parse(req.body);
      const zone = await storage.createUnsafeZone(zoneData);
      res.status(201).json(zone);
    } catch (error) {
      if(error instanceof z.ZodError)return res.status(400).json({message:'Invalid area details'});console.error('Area creation failed');
      res.status(500).json({ message: 'Internal server error' });
    }
  });

  app.delete('/api/zones/:id', authenticateToken, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
    try {
      await storage.deleteUnsafeZone(req.params.id);
      res.status(204).send();
    } catch (error) {
      console.error('Delete zone error:', error);
      res.status(500).json({ message: 'Internal server error' });
    }
  });

  await registerVoiceCallbacks(app);
  await registerTwilioCallbacks(app);
  await registerTwilioTest(app,authenticateToken,requireAdmin);
  await registerEmailFallback(app,authenticateToken);
  await registerWhatsAppRoutes(app,authenticateToken);
  await registerHelpRoutes(app, authenticateToken, requireAdmin);
  await registerEmergencyRoutes(app, authenticateToken);
  await registerTrackingRoutes(app, authenticateToken);
  const httpServer = createServer(app);
  return httpServer;
}
