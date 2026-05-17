/**
 * FAYsales PNL — Serveur Multi-Dépôts
 * Stack : Node.js + Express + PostgreSQL (Supabase)
 * Auth  : JWT (Bearer token)
 */

require('dotenv').config();
const express    = require('express');
const { Pool }   = require('pg');
const bcrypt     = require('bcryptjs');
const jwt        = require('jsonwebtoken');
const cors       = require('cors');
const helmet     = require('helmet');
const rateLimit  = require('express-rate-limit');

const app  = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'faysales_secret_key_change_in_prod';

// ── BASE DE DONNÉES ──
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false
});

// ── MIDDLEWARES ──
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({
  origin: '*', // En production : mettre vos domaines autorisés
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));
app.use(express.json({ limit: '10mb' }));
app.use(express.static('public')); // Servir les fichiers HTML statiques

// Rate limiting
const limiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 200 });
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, message: { error: 'Trop de tentatives, réessayez dans 15 minutes' } });
app.use('/api/', limiter);
app.use('/api/auth/', authLimiter);

// ── INITIALISATION BASE DE DONNÉES ──
async function initDB() {
  const client = await pool.connect();
  try {
    await client.query(`
      -- Table utilisateurs (responsables dépôt + admin)
      CREATE TABLE IF NOT EXISTS users (
        id          SERIAL PRIMARY KEY,
        email       VARCHAR(255) UNIQUE NOT NULL,
        password    VARCHAR(255) NOT NULL,
        nom         VARCHAR(255) NOT NULL,
        role        VARCHAR(20) NOT NULL DEFAULT 'depot',  -- 'admin' | 'depot' | 'readonly'
        depot_id    INTEGER,
        actif       BOOLEAN DEFAULT true,
        created_at  TIMESTAMPTZ DEFAULT NOW(),
        last_login  TIMESTAMPTZ
      );

      -- Table dépôts
      CREATE TABLE IF NOT EXISTS depots (
        id              SERIAL PRIMARY KEY,
        code            VARCHAR(50) UNIQUE NOT NULL,
        nom             VARCHAR(255) NOT NULL,
        region          VARCHAR(100),
        wilaya          VARCHAR(100),
        actif           BOOLEAN DEFAULT true,
        created_at      TIMESTAMPTZ DEFAULT NOW()
      );

      -- Table données PNL (une ligne par dépôt, stockage JSON complet)
      CREATE TABLE IF NOT EXISTS pnl_data (
        id          SERIAL PRIMARY KEY,
        depot_id    INTEGER NOT NULL REFERENCES depots(id) ON DELETE CASCADE,
        annee       INTEGER NOT NULL DEFAULT EXTRACT(YEAR FROM NOW()),
        data        JSONB NOT NULL DEFAULT '{}',
        updated_at  TIMESTAMPTZ DEFAULT NOW(),
        updated_by  INTEGER REFERENCES users(id),
        UNIQUE(depot_id, annee)
      );

      -- Table historique des sauvegardes (audit trail)
      CREATE TABLE IF NOT EXISTS pnl_history (
        id          SERIAL PRIMARY KEY,
        depot_id    INTEGER NOT NULL REFERENCES depots(id) ON DELETE CASCADE,
        annee       INTEGER NOT NULL,
        data        JSONB NOT NULL,
        saved_at    TIMESTAMPTZ DEFAULT NOW(),
        saved_by    INTEGER REFERENCES users(id),
        note        TEXT
      );

      -- Index
      CREATE INDEX IF NOT EXISTS idx_pnl_data_depot ON pnl_data(depot_id, annee);
      CREATE INDEX IF NOT EXISTS idx_history_depot ON pnl_history(depot_id, annee);
    `);

    // Créer l'admin par défaut si inexistant
    const adminEmail = process.env.ADMIN_EMAIL || 'admin@faysales.com';
    const adminPwd   = process.env.ADMIN_PASSWORD || 'AdminFAY2026!';
    const exists = await client.query('SELECT id FROM users WHERE email=$1', [adminEmail]);
    if (!exists.rows.length) {
      const hash = await bcrypt.hash(adminPwd, 12);
      await client.query(
        'INSERT INTO users (email, password, nom, role) VALUES ($1,$2,$3,$4)',
        [adminEmail, hash, 'Administrateur FAYsales', 'admin']
      );
      console.log(`✅ Admin créé : ${adminEmail}`);
    }

    console.log('✅ Base de données initialisée');
  } finally {
    client.release();
  }
}

// ── MIDDLEWARE AUTH ──
function authMiddleware(roles = []) {
  return (req, res, next) => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Token manquant' });
    }
    try {
      const token = header.split(' ')[1];
      const decoded = jwt.verify(token, JWT_SECRET);
      req.user = decoded;
      if (roles.length && !roles.includes(decoded.role)) {
        return res.status(403).json({ error: 'Accès refusé' });
      }
      next();
    } catch {
      return res.status(401).json({ error: 'Token invalide ou expiré' });
    }
  };
}

// ════════════════════════════════════════
//  AUTH
// ════════════════════════════════════════

// POST /api/auth/login
app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'Email et mot de passe requis' });

  try {
    const result = await pool.query(
      'SELECT u.*, d.nom as depot_nom, d.code as depot_code FROM users u LEFT JOIN depots d ON u.depot_id=d.id WHERE u.email=$1 AND u.actif=true',
      [email.toLowerCase().trim()]
    );
    const user = result.rows[0];
    if (!user || !(await bcrypt.compare(password, user.password))) {
      return res.status(401).json({ error: 'Email ou mot de passe incorrect' });
    }

    // Mettre à jour last_login
    await pool.query('UPDATE users SET last_login=NOW() WHERE id=$1', [user.id]);

    const token = jwt.sign(
      { id: user.id, email: user.email, nom: user.nom, role: user.role, depot_id: user.depot_id },
      JWT_SECRET,
      { expiresIn: '8h' }
    );

    res.json({
      token,
      user: {
        id: user.id, email: user.email, nom: user.nom, role: user.role,
        depot_id: user.depot_id, depot_nom: user.depot_nom, depot_code: user.depot_code
      }
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// POST /api/auth/refresh
app.post('/api/auth/refresh', authMiddleware(), async (req, res) => {
  const token = jwt.sign(
    { id: req.user.id, email: req.user.email, nom: req.user.nom, role: req.user.role, depot_id: req.user.depot_id },
    JWT_SECRET,
    { expiresIn: '8h' }
  );
  res.json({ token });
});

// GET /api/auth/me
app.get('/api/auth/me', authMiddleware(), (req, res) => res.json(req.user));

// ════════════════════════════════════════
//  DÉPÔTS (admin seulement)
// ════════════════════════════════════════

// GET /api/depots
app.get('/api/depots', authMiddleware(['admin']), async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT d.*, COUNT(DISTINCT u.id) as nb_users
      FROM depots d
      LEFT JOIN users u ON u.depot_id=d.id AND u.actif=true
      WHERE d.actif=true
      GROUP BY d.id
      ORDER BY d.nom
    `);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/depots — créer un dépôt
app.post('/api/depots', authMiddleware(['admin']), async (req, res) => {
  const { code, nom, region, wilaya } = req.body;
  if (!code || !nom) return res.status(400).json({ error: 'Code et nom requis' });
  try {
    const result = await pool.query(
      'INSERT INTO depots (code,nom,region,wilaya) VALUES ($1,$2,$3,$4) RETURNING *',
      [code.toUpperCase(), nom, region || null, wilaya || null]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Code dépôt déjà utilisé' });
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/depots/:id — modifier un dépôt
app.put('/api/depots/:id', authMiddleware(['admin']), async (req, res) => {
  const { nom, region, wilaya, actif } = req.body;
  try {
    const result = await pool.query(
      'UPDATE depots SET nom=COALESCE($1,nom), region=COALESCE($2,region), wilaya=COALESCE($3,wilaya), actif=COALESCE($4,actif) WHERE id=$5 RETURNING *',
      [nom, region, wilaya, actif, req.params.id]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Dépôt introuvable' });
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/depots/:id
app.delete('/api/depots/:id', authMiddleware(['admin']), async (req, res) => {
  try {
    await pool.query('UPDATE depots SET actif=false WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ════════════════════════════════════════
//  UTILISATEURS (admin)
// ════════════════════════════════════════

// GET /api/users
app.get('/api/users', authMiddleware(['admin']), async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT u.id, u.email, u.nom, u.role, u.actif, u.last_login, u.created_at,
             d.nom as depot_nom, d.code as depot_code
      FROM users u LEFT JOIN depots d ON u.depot_id=d.id
      ORDER BY u.created_at DESC
    `);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/users — créer un utilisateur
app.post('/api/users', authMiddleware(['admin']), async (req, res) => {
  const { email, password, nom, role, depot_id } = req.body;
  if (!email || !password || !nom) return res.status(400).json({ error: 'Email, mot de passe et nom requis' });
  if (!['admin', 'depot', 'readonly'].includes(role)) return res.status(400).json({ error: 'Rôle invalide' });
  try {
    const hash = await bcrypt.hash(password, 12);
    const result = await pool.query(
      'INSERT INTO users (email,password,nom,role,depot_id) VALUES ($1,$2,$3,$4,$5) RETURNING id,email,nom,role,depot_id',
      [email.toLowerCase(), hash, nom, role, depot_id || null]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Email déjà utilisé' });
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/users/:id — modifier (mot de passe, rôle, dépôt)
app.put('/api/users/:id', authMiddleware(['admin']), async (req, res) => {
  const { password, nom, role, depot_id, actif } = req.body;
  try {
    let hashPwd = null;
    if (password) hashPwd = await bcrypt.hash(password, 12);
    await pool.query(
      `UPDATE users SET
        nom=COALESCE($1,nom),
        password=COALESCE($2,password),
        role=COALESCE($3,role),
        depot_id=COALESCE($4,depot_id),
        actif=COALESCE($5,actif)
       WHERE id=$6`,
      [nom, hashPwd, role, depot_id, actif, req.params.id]
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/users/:id
app.delete('/api/users/:id', authMiddleware(['admin']), async (req, res) => {
  if (req.user.id === parseInt(req.params.id)) return res.status(400).json({ error: 'Impossible de se supprimer soi-même' });
  await pool.query('UPDATE users SET actif=false WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
});

// ════════════════════════════════════════
//  PNL DATA
// ════════════════════════════════════════

// Vérifier accès à un dépôt
function canAccessDepot(user, depotId) {
  if (user.role === 'admin') return true;
  return user.depot_id === parseInt(depotId);
}

// GET /api/pnl/:depot_id/:annee — charger les données PNL
app.get('/api/pnl/:depot_id/:annee', authMiddleware(), async (req, res) => {
  const { depot_id, annee } = req.params;
  if (!canAccessDepot(req.user, depot_id)) return res.status(403).json({ error: 'Accès refusé à ce dépôt' });

  try {
    const result = await pool.query(
      'SELECT data, updated_at FROM pnl_data WHERE depot_id=$1 AND annee=$2',
      [depot_id, annee]
    );
    if (!result.rows.length) return res.json({ data: null, updated_at: null });
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/pnl/:depot_id/:annee — sauvegarder les données PNL
app.post('/api/pnl/:depot_id/:annee', authMiddleware(['admin', 'depot']), async (req, res) => {
  const { depot_id, annee } = req.params;
  if (!canAccessDepot(req.user, depot_id)) return res.status(403).json({ error: 'Accès refusé à ce dépôt' });

  const { data, note } = req.body;
  if (!data) return res.status(400).json({ error: 'Données PNL manquantes' });

  try {
    // Upsert données actuelles
    await pool.query(`
      INSERT INTO pnl_data (depot_id, annee, data, updated_at, updated_by)
      VALUES ($1,$2,$3,NOW(),$4)
      ON CONFLICT (depot_id, annee)
      DO UPDATE SET data=$3, updated_at=NOW(), updated_by=$4
    `, [depot_id, annee, JSON.stringify(data), req.user.id]);

    // Sauvegarder dans l'historique
    await pool.query(
      'INSERT INTO pnl_history (depot_id, annee, data, saved_by, note) VALUES ($1,$2,$3,$4,$5)',
      [depot_id, annee, JSON.stringify(data), req.user.id, note || null]
    );

    res.json({ ok: true, saved_at: new Date().toISOString() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/pnl/:depot_id/:annee/history — historique des sauvegardes
app.get('/api/pnl/:depot_id/:annee/history', authMiddleware(), async (req, res) => {
  const { depot_id, annee } = req.params;
  if (!canAccessDepot(req.user, depot_id)) return res.status(403).json({ error: 'Accès refusé' });

  try {
    const result = await pool.query(`
      SELECT h.id, h.saved_at, h.note, u.nom as saved_by_nom
      FROM pnl_history h
      LEFT JOIN users u ON h.saved_by=u.id
      WHERE h.depot_id=$1 AND h.annee=$2
      ORDER BY h.saved_at DESC
      LIMIT 50
    `, [depot_id, annee]);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/pnl/:depot_id/:annee/history/:history_id — restaurer une version
app.get('/api/pnl/:depot_id/:annee/history/:history_id', authMiddleware(), async (req, res) => {
  const { depot_id, history_id } = req.params;
  if (!canAccessDepot(req.user, depot_id)) return res.status(403).json({ error: 'Accès refusé' });

  try {
    const result = await pool.query(
      'SELECT data, saved_at FROM pnl_history WHERE id=$1 AND depot_id=$2',
      [history_id, depot_id]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Version introuvable' });
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ════════════════════════════════════════
//  CONSOLIDATION DIRECTION (admin)
// ════════════════════════════════════════

// GET /api/consolidation/:annee — agréger tous les dépôts
app.get('/api/consolidation/:annee', authMiddleware(['admin']), async (req, res) => {
  const { annee } = req.params;
  try {
    const result = await pool.query(`
      SELECT d.id, d.code, d.nom, d.region, d.wilaya,
             p.data, p.updated_at,
             u.nom as updated_by_nom
      FROM depots d
      LEFT JOIN pnl_data p ON p.depot_id=d.id AND p.annee=$1
      LEFT JOIN users u ON p.updated_by=u.id
      WHERE d.actif=true
      ORDER BY d.nom
    `, [annee]);

    // Calculer les totaux consolidés
    const depots = result.rows;
    let totalCA = 0, totalMarge = 0, totalCharges = 0, totalRistournes = 0;

    depots.forEach(d => {
      if (!d.data) return;
      const data = d.data;
      // CA total depuis salesDataComputed
      if (data.salesDataComputed) {
        Object.values(data.salesDataComputed).forEach(mois => {
          Object.values(mois.fournisseurs || {}).forEach(types => {
            Object.values(types).forEach(vals => {
              totalCA += vals.NetHT || 0;
              totalMarge += (vals.NetHT || 0) - (vals.ValAchat || 0);
            });
          });
        });
      }
    });

    res.json({
      annee,
      depots,
      consolidation: { totalCA, totalMarge, totalCharges, totalRistournes, nbDepots: depots.length }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/consolidation/:annee/kpis — KPIs synthétiques par dépôt
app.get('/api/consolidation/:annee/kpis', authMiddleware(['admin']), async (req, res) => {
  const { annee } = req.params;
  try {
    const result = await pool.query(`
      SELECT d.id, d.code, d.nom, d.region, d.wilaya, p.data, p.updated_at
      FROM depots d
      LEFT JOIN pnl_data p ON p.depot_id=d.id AND p.annee=$1
      WHERE d.actif=true ORDER BY d.nom
    `, [annee]);

    const kpis = result.rows.map(d => {
      const kpi = { id: d.id, code: d.code, nom: d.nom, region: d.region, wilaya: d.wilaya, updated_at: d.updated_at, hasData: !!d.data };
      if (!d.data) return { ...kpi, ca: 0, marge: 0, charges: 0, ristournes: 0, net: 0, txNet: 0 };

      let ca = 0, marge = 0;
      if (d.data.salesDataComputed) {
        Object.values(d.data.salesDataComputed).forEach(m => {
          Object.values(m.fournisseurs || {}).forEach(types => {
            Object.values(types).forEach(v => {
              ca += v.NetHT || 0;
              marge += (v.NetHT || 0) - (v.ValAchat || 0);
            });
          });
        });
      }

      let charges = 0;
      if (d.data.chargesFamilles) {
        Object.values(d.data.chargesFamilles).forEach(f => {
          Object.values(f.moisOrig || {}).forEach(v => charges += v);
        });
      }

      let ristournes = 0;
      if (d.data.ristournes) {
        Object.values(d.data.ristournes).forEach(r => {
          Object.values(r).forEach(mois => Object.values(mois).forEach(v => ristournes += v || 0));
        });
      }

      const net = marge + ristournes - charges;
      const txNet = ca > 0 ? (net / ca * 100) : 0;
      return { ...kpi, ca, marge, charges, ristournes, net, txNet };
    });

    res.json(kpis);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ════════════════════════════════════════
//  SANTÉ SERVEUR
// ════════════════════════════════════════
app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', version: '1.0.0', timestamp: new Date().toISOString() });
  } catch {
    res.status(503).json({ status: 'error', db: 'unreachable' });
  }
});

// ── DÉMARRAGE ──
async function start() {
  try {
    await initDB();
    app.listen(PORT, () => {
      console.log(`🚀 FAYsales Server démarré sur http://localhost:${PORT}`);
      console.log(`📊 API disponible sur http://localhost:${PORT}/api/`);
      console.log(`🌍 Environnement : ${process.env.NODE_ENV || 'development'}`);
    });
  } catch (err) {
    console.error('❌ Erreur démarrage :', err);
    process.exit(1);
  }
}

start();
