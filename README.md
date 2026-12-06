# CONTINUUM
### Start Anywhere. Continue Everywhere. Never Lose Your Progress.

**CONTINUUM** is an offline-first, cross-device student application portal that automatically saves, synchronizes, and restores unfinished application progress across devices.

## Overview

Students often lose their application progress because of browser closures, network interruptions, or switching between devices.

CONTINUUM addresses this problem by automatically capturing application state, saving changes locally, and synchronizing them with cloud storage. Students can begin filling out an application on a laptop and continue on a mobile device without manually saving or restoring their progress.

## Problem Statement

Traditional online application portals often depend on continuous internet connectivity and a single-device workflow. Users may lose unfinished work when:
- The internet connection is interrupted.
- The browser is accidentally closed.
- They switch between devices.
- Multiple devices make conflicting changes.
- Application data is not properly synchronized.

## Our Solution

CONTINUUM provides an offline-first application experience with automatic state persistence, cloud synchronization, conflict resolution, and cross-device recovery.

The system maintains local application data and synchronizes pending changes with the cloud when connectivity returns.

## Key Features

- **Automatic State Capture:** Automatically captures form data, navigation state, and application progress.
- **Cross-Device Synchronization:** Continue an unfinished application across laptops and mobile devices.
- **Offline Editing:** Continue editing while offline within an already-open browser session.
- **Local Persistence:** Uses IndexedDB to preserve application data locally.
- **Durable Sync Outbox:** Stores pending operations and synchronizes them after reconnection.
- **Conflict Resolution:** Handles conflicting updates from multiple devices.
- **Automatic Recovery:** Restores unfinished application progress.
- **Secure Authentication:** Provides user authentication through Supabase.
- **Private Document Storage:** Protects uploaded application documents.
- **Submission Protection:** Prevents modification of submitted applications.

## Application Workflow

CONTINUUM provides a five-section student application workflow:

1. Personal Details
2. Education Details
3. Skills & Projects
4. Documents
5. Review & Submit

Application progress is automatically saved as users move through the sections.

## Technology Stack

| Category | Technologies |
|---|---|
| Frontend | React 19, TypeScript |
| Styling | Tailwind CSS |
| Build Tool | Vite |
| State Management | Zustand |
| Local Database | IndexedDB, Dexie.js |
| Backend Services | Supabase |
| Authentication | Supabase Auth |
| Cloud Database | PostgreSQL |
| File Storage | Supabase Storage |

## System Architecture

CONTINUUM follows an offline-first architecture:

1. **Presentation Layer:** React components and application pages.
2. **State Management Layer:** Zustand manages application state.
3. **Local Persistence Layer:** IndexedDB stores application data locally.
4. **Synchronization Layer:** A durable outbox manages pending cloud operations.
5. **Cloud Layer:** Supabase provides authentication, PostgreSQL database services, and private document storage.
6. **Recovery and Conflict Layer:** Reconciles local and cloud state and restores unfinished workflows.

## Offline Functionality

CONTINUUM supports:
- Local draft saving through IndexedDB.
- Editing while offline within an open browser session.
- Durable storage of pending synchronization operations.
- Automatic cloud synchronization after reconnecting.

**Limitation:** Progressive Web App functionality and service workers have intentionally been removed. Therefore, the application requires an internet connection to load or reload its website when the browser is offline. Offline editing is supported only while the application remains open and available in the browser.

## Installation and Setup

### Prerequisites

- Node.js
- npm
- A Supabase project

### 1. Clone the repository

```bash
git clone YOUR_REPOSITORY_URL
cd CONTINUUM
```

### 2. Install dependencies

```bash
npm install
```

### 3. Configure environment variables

Create a `.env` file in the project root:

```env
VITE_SUPABASE_URL=your_supabase_project_url
VITE_SUPABASE_PUBLISHABLE_KEY=your_supabase_publishable_key
```

Use your own Supabase project credentials. Never commit secret keys or service-role keys to GitHub.

### 4. Start the development server

```bash
npm run dev
```

### 5. Create a production build

```bash
npm run build
```

## Security

CONTINUUM incorporates:
- Supabase authentication.
- Row Level Security (RLS).
- User-specific application data isolation.
- Private document storage.
- Ownership validation for cloud records.
- Protection against modifications after submission.

## Testing and Quality Assurance

The project includes automated checks for:
- Application state persistence.
- Offline editing and synchronization.
- Cross-device recovery.
- Conflict resolution.
- Authentication and user isolation.
- Submitted-application protection.
- TypeScript validation.
- Production build verification.

Latest reported automated QA results:

- 50 PASS
- 0 FAIL
- 4 BLOCKED

Some physical-device and live-service checks remain subject to manual verification. Refer to `CONTINUUM_COMPLETE_QA_REPORT.md` for detailed results.

## Future Enhancements

- Improved synchronization diagnostics.
- Additional recovery and conflict-resolution strategies.
- Enhanced accessibility.
- Performance optimization for large applications.
- Expanded automated end-to-end testing.

## Project Status

**Development Status:** Conditionally Ready — manual pre-launch verification remains.

## Author

**Guna sekhar boorlu**

B.Tech – Computer Science and Engineering (AI & ML)

GitHub: https://github.com/gunasekharboorlu

## License

Specify the license applicable to this repository. If you intend to make the project open source, consider adding an MIT License.
