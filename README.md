# FAYsales PNL — Serveur Multi-Dépôts

## 🚀 Déploiement en 5 étapes

---

### ÉTAPE 1 — Créer la base de données (Supabase)

1. Aller sur **https://supabase.com** → Créer un compte gratuit
2. Cliquer **"New project"**
3. Choisir un nom : `faysales-pnl`
4. Définir un mot de passe fort → **Notez-le**
5. Région : **EU West** (Frankfurt) — plus proche d'Algérie
6. Attendre 2 minutes que le projet se crée
7. Aller dans **Settings → Database → Connection string → URI**
8. Copier l'URL (commence par `postgresql://postgres:...`)

---

### ÉTAPE 2 — Déployer sur Railway

1. Aller sur **https://railway.app** → Créer un compte (gratuit)
2. Cliquer **"New Project" → "Deploy from GitHub repo"**
3. Si vous n'avez pas GitHub :
   - Aller sur **https://github.com** → Créer un compte
   - Créer un nouveau repository `faysales-server`
   - Uploader les fichiers `server.js`, `package.json`
4. Railway détecte automatiquement Node.js et déploie

---

### ÉTAPE 3 — Configurer les variables d'environnement sur Railway

Dans Railway → votre projet → **Variables** :

```
DATABASE_URL     = postgresql://postgres:[MOT_DE_PASSE]@db.[REF].supabase.co:5432/postgres
JWT_SECRET       = [une chaîne aléatoire de 40+ caractères]
ADMIN_EMAIL      = votre@email.com
ADMIN_PASSWORD   = MotDePasseAdmin2026!
NODE_ENV         = production
PORT             = 3000
```

---

### ÉTAPE 4 — Récupérer votre URL publique

Railway vous donne une URL du type :
`https://faysales-server-production.up.railway.app`

C'est votre **API_URL** à utiliser dans le fichier HTML.

---

### ÉTAPE 5 — Configurer le fichier PNL HTML

Dans le fichier `pnl_baraki_v2.html`, modifier :

```javascript
const API_URL = 'https://faysales-server-production.up.railway.app';
```

---

## 📡 Endpoints API

### Auth
| Méthode | Endpoint | Description |
|---|---|---|
| POST | `/api/auth/login` | Connexion |
| GET | `/api/auth/me` | Profil utilisateur |
| POST | `/api/auth/refresh` | Rafraîchir le token |

### Dépôts (admin)
| Méthode | Endpoint | Description |
|---|---|---|
| GET | `/api/depots` | Liste des dépôts |
| POST | `/api/depots` | Créer un dépôt |
| PUT | `/api/depots/:id` | Modifier un dépôt |
| DELETE | `/api/depots/:id` | Désactiver un dépôt |

### Utilisateurs (admin)
| Méthode | Endpoint | Description |
|---|---|---|
| GET | `/api/users` | Liste des utilisateurs |
| POST | `/api/users` | Créer un utilisateur |
| PUT | `/api/users/:id` | Modifier |
| DELETE | `/api/users/:id` | Désactiver |

### PNL Data
| Méthode | Endpoint | Description |
|---|---|---|
| GET | `/api/pnl/:depot_id/:annee` | Charger les données |
| POST | `/api/pnl/:depot_id/:annee` | Sauvegarder |
| GET | `/api/pnl/:depot_id/:annee/history` | Historique |
| GET | `/api/pnl/:depot_id/:annee/history/:id` | Restaurer une version |

### Consolidation Direction (admin)
| Méthode | Endpoint | Description |
|---|---|---|
| GET | `/api/consolidation/:annee` | Toutes les données |
| GET | `/api/consolidation/:annee/kpis` | KPIs par dépôt |

---

## 👥 Rôles utilisateurs

| Rôle | Accès |
|---|---|
| `admin` | Tous les dépôts + gestion utilisateurs + consolidation |
| `depot` | Son dépôt uniquement (lecture + écriture) |
| `readonly` | Son dépôt uniquement (lecture seule) |

---

## 🔒 Sécurité

- Mots de passe hashés avec **bcrypt** (12 rounds)
- Authentification **JWT** (expire après 8h)
- **Rate limiting** : 200 req/15min général, 20 req/15min sur /auth
- **Helmet** : headers de sécurité HTTP
- **CORS** configurable par domaine

---

## 📁 Structure fichiers

```
faysales-server/
├── server.js          ← Serveur principal (API complète)
├── package.json       ← Dépendances Node.js
├── .env.example       ← Variables d'environnement (modèle)
├── .env               ← Variables réelles (NE PAS committer)
└── README.md          ← Ce fichier
```

---

## 🆘 Support

En cas de problème :
1. Vérifier les logs Railway (onglet **Deployments → Logs**)
2. Vérifier que `DATABASE_URL` est correct (tester sur Supabase)
3. Vérifier que le serveur répond : `GET /api/health`
