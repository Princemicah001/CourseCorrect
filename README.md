# CourseCorrect — Free University Academic Resource Library

CourseCorrect is a professional academic resource platform where university students can discover, preview and download past examination papers, revision materials and academic notes — completely free.

The initial launch is **completely free for students**. There are no payment prompts, no subscriptions, and no download charges. All published resources are accessible at no cost.

## Academic Hierarchy

Resources are organized by:

- **University** → **Campus** → **Faculty** → **Course** → **Unit** → **Academic Year** → **Semester** → **Examination Session** → **Resource/Document**

Students can search, browse, filter, preview and download published resources. Administrators have a separate dashboard for managing the academic hierarchy and uploaded documents.

## Technology Stack

- **Hosting**: Render Web Service
- **Database**: Neon PostgreSQL
- **Document Storage**: Cloudinary (PDFs stored server-side, never in PostgreSQL)
- **Backend**: Node.js (native `http` server)
- **Frontend**: Vanilla HTML/CSS/JS

## Table of Contents

1. [Local Installation](#1-local-installation)
2. [Environment Variables](#2-environment-variables)
3. [Neon PostgreSQL Setup](#3-neon-postgresql-setup)
4. [Database Migration](#4-database-migration)
5. [Cloudinary Configuration](#5-cloudinary-configuration)
6. [Initial Administrator Creation](#6-initial-administrator-creation)
7. [Local Development](#7-local-development)
8. [Render Deployment](#8-render-deployment)
9. [Production Environment Configuration](#9-production-environment-configuration)
10. [Initial Free Launch Procedure](#10-initial-free-launch-procedure)

---

## 1. Local Installation

```bash
# Clone the repository
git clone https://github.com/Princemicah001/CourseCorrect.git
cd CourseCorrect

# Switch to the free-launch branch
git checkout redesign/free-launch

# Install dependencies
npm install
```

Node.js >= 20 is required (see `engines` in `package.json`).

---

## 2. Environment Variables

Copy `.env.example` to `.env` and fill in your values:

```bash
cp .env.example .env
```

### Required Variables

| Variable | Description | Example |
|----------|-------------|---------|
| `NODE_ENV` | Application environment | `development` or `production` |
| `PORT` | Port the server listens on | `10000` |
| `DATABASE_URL` | Neon PostgreSQL connection string | `postgresql://user:pass@host.neon.tech/db?sslmode=require` |
| `CLOUDINARY_CLOUD_NAME` | Cloudinary cloud name | `mycloud` |
| `CLOUDINARY_API_KEY` | Cloudinary API key | `123456789012345` |
| `CLOUDINARY_API_SECRET` | Cloudinary API secret (server-side only) | `abcd1234...` |
| `ADMIN_EMAIL` | Initial administrator email | `admin@example.com` |
| `ADMIN_PASSWORD` | Initial administrator password | `change_me_in_production` |

### Optional Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `PG_POOL_MAX` | Max PostgreSQL pool connections | `5` |
| `PGSSLMODE` | PostgreSQL SSL mode | `require` |
| `VERCEL` | Set automatically on Vercel | (unset locally) |

### Security

- `.env` is listed in `.gitignore` and must never be committed.
- Never expose `CLOUDINARY_API_SECRET`, `DATABASE_URL`, or `ADMIN_PASSWORD` in frontend code or logs.
- `CLOUDINARY_API_SECRET` is read only server-side for signed uploads.

---

## 3. Neon PostgreSQL Setup

1. Create an account at [Neon](https://neon.tech).
2. Create a new project and database.
3. Copy the connection string from the Neon dashboard (it includes `sslmode=require`).
4. Paste it into `DATABASE_URL` in your `.env` file.

Example connection string:

```
postgresql://user:password@ep-cool-resonance-123456.us-east-1.aws.neon.tech/coursedb?sslmode=require
```

---

## 4. Database Migration

The schema is defined in `db/schema.sql` and applied via the migration script.

### Run Migration

```bash
npm run db:migrate
```

This reads `.env`, connects to Neon PostgreSQL, and creates all tables:

- `universities`, `campuses`, `faculties`, `courses`, `units` — academic hierarchy
- `documents` — published resources with Cloudinary asset references
- `admins` — administrator accounts
- `admin_sessions` — signed-in admin sessions
- `admin_audit_logs` — administrator activity history

### Safe to Re-run

The migration uses `CREATE TABLE IF NOT EXISTS` and `ON CONFLICT ... DO NOTHING`, so it is safe to execute multiple times. No data is lost on re-run.

### No Fabricated Seed Data

The migration intentionally does **not** insert universities, courses, or resources. The academic hierarchy is built organically as administrators upload documents through the admin console.

---

## 5. Cloudinary Configuration

PDFs are stored in Cloudinary (not in PostgreSQL). Only metadata and asset references are stored in the database.

1. Create an account at [Cloudinary](https://cloudinary.com).
2. From the Dashboard, copy:
   - Cloud Name
   - API Key
   - API Secret
3. Add these to your `.env` file:
   ```
   CLOUDINARY_CLOUD_NAME=your_cloud_name
   CLOUDINARY_API_KEY=your_api_key
   CLOUDINARY_API_SECRET=your_api_secret
   ```

### Upload Flow

1. Admin requests a signed upload signature from `POST /api/admin/upload-signature`.
2. The browser uploads the PDF directly to Cloudinary using the signature.
3. On success, the admin submits document metadata to `POST /api/admin/documents`, which stores the Cloudinary `public_id`, `secure_url`, and file metadata in PostgreSQL.
4. Download/preview endpoints redirect to the Cloudinary `secure_url`.
5. Deleting a document removes both the database record and the Cloudinary asset.

---

## 6. Initial Administrator Creation

The initial administrator is provisioned automatically from `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env`.

1. Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env`.
2. Run `npm run db:migrate` to create the `admins` table.
3. Start the server (`npm start`).
4. Open `http://localhost:10000/admin.html`.
5. Sign in with the email and password from `.env`.
6. The admin account is created on first login if it does not already exist (`ON CONFLICT(email) DO NOTHING`).

Change `ADMIN_PASSWORD` in production before first launch.

---

## 7. Local Development

```bash
# Start the development server
npm start

# Run validation (JavaScript syntax + JSON checks)
npm run check

# Run database migration
npm run db:migrate
```

- **Student Marketplace**: `http://localhost:10000/index.html`
- **Admin Console**: `http://localhost:10000/admin.html`
- **API Base**: `http://localhost:10000/api/materials`
- **Health Check**: `http://localhost:10000/api/health`

The server loads `.env` automatically on startup. Without `DATABASE_URL`, catalogue APIs return an error and the health check reports `degraded`.

---

## 8. Render Deployment

### Create the Web Service

1. Connect your GitHub repository (`Princemicah001/CourseCorrect`) to Render.
2. Create a new **Web Service**.
3. Select the `redesign/free-launch` branch for staging.

### Render Settings

| Setting | Value |
|---------|-------|
| Runtime | Node |
| Build Command | `npm install` |
| Start Command | `npm start` |
| Node Version | >= 20 (set in `package.json` `engines`) |
| Branch | `redesign/free-launch` |

### Environment Variables (Render Dashboard)

Add the following in the Render environment variables section:

```
NODE_ENV=production
PORT=10000
DATABASE_URL=<your Neon connection string>
CLOUDINARY_CLOUD_NAME=<your Cloudinary cloud name>
CLOUDINARY_API_KEY=<your Cloudinary API key>
CLOUDINARY_API_SECRET=<your Cloudinary API secret>
ADMIN_EMAIL=admin@example.com
ADMIN_PASSWORD=<strong-production-password>
```

### Database Initialization

After deploying to Render:

1. Open the Render shell for your web service.
2. Run `npm run db:migrate` to initialize the database schema.
3. The admin account is created on first sign-in using `ADMIN_EMAIL`/`ADMIN_PASSWORD`.

### Health Check

Render will automatically health-check your service. The `/api/health` endpoint returns:

- `200 OK` when database and Cloudinary are configured
- `503 Service Unavailable` when dependencies are missing

---

## 9. Production Environment Configuration

Before launching publicly:

1. **Change `ADMIN_PASSWORD`** to a strong, unique password.
2. **Set `NODE_ENV=production`**.
3. **Verify `DATABASE_URL`** points to your production Neon database (not a test/staging DB).
4. **Verify Cloudinary credentials** are for your production Cloudinary cloud.
5. **Run `npm run db:migrate`** on the production database.
6. **Sign in as admin** at `https://your-app.onrender.com/admin.html` and confirm access.
7. **Upload at least one document** to verify the full upload → preview → download workflow.
8. **Test `/api/health`** returns `200 OK`.

---

## 10. Initial Free Launch Procedure

For the initial public release:

1. All `access_tier` values are set to `free` by default when documents are uploaded.
2. `price_minor` is always `0` (free).
3. The download endpoint (`GET /api/documents/:id/download`) returns `302` redirect to Cloudinary with no payment required.
4. Students never encounter payment prompts — payment functionality remains disabled.
5. No subscription requirements or payment dependencies are introduced.

### Launch Checklist

- [ ] `.env` configured with production values (not committed to Git)
- [ ] `npm run db:migrate` executed on production database
- [ ] Admin sign-in works at `/admin.html`
- [ ] At least one document uploaded successfully
- [ ] Student can browse, search, and download at `/index.html`
- [ ] `/api/health` returns `200 OK`
- [ ] Mobile layout verified on phone/tablet/desktop
- [ ] Empty search results display correctly
- [ ] Pagination works when more than 100 documents exist

### Future Monetisation

The `documents` table retains `access_tier` (`free`/`paid`) and `price_minor` columns for future monetisation. These remain unused in the free launch and can be activated later without schema changes.

---

## API Reference

### Public Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/health` | GET | Service health check |
| `/api/materials` | GET | Browse/search published documents (with filters & pagination) |
| `/api/documents/:id/download` | GET | Redirect to Cloudinary PDF (free, no auth) |
| `/api/documents/:id/preview` | GET | Redirect to Cloudinary PDF (free, no auth) |

**Query params for `/api/materials`**: `q`, `university`, `faculty`, `type`, `year`, `limit` (max 100), `offset`

### Admin Endpoints (require `cc_admin` session cookie)

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/admin/login` | POST | Administrator sign-in |
| `/api/admin/logout` | POST | Administrator sign-out |
| `/api/admin/me` | GET | Current admin session |
| `/api/admin/upload-signature` | POST | Cloudinary signed upload parameters |
| `/api/admin/documents` | GET | List all documents |
| `/api/admin/documents` | POST | Create/publish a document |
| `/api/admin/documents/:id` | PATCH | Update document metadata |
| `/api/admin/documents/:id` | DELETE | Delete document + Cloudinary asset |
| `/api/admin/activity` | GET | Admin activity audit log (last 100) |
| `/api/admin/hierarchy` | GET | Browse academic hierarchy |

---

## License

ISC License