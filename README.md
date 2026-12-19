# OpenConnect

A production-ready, real-time messaging platform engineered for secure communication and high performance. It delivers end-to-end encrypted private chats, peer-to-peer WebRTC voice and video calling, and a responsive modern interface.

---

## Table of Contents

- [Features](#features)
- [Tech Stack](#tech-stack)
- [System Architecture](#system-architecture)
- [Services and Ports](#services-and-ports)
- [Getting Started](#getting-started)
  - [Prerequisites](#prerequisites)
  - [Installation](#installation)
  - [Environment Variables](#environment-variables)
  - [Running Locally](#running-locally)
- [Project Structure](#project-structure)

---

## Features

- **End-to-End Encryption (E2EE):** One-on-one private chats are secured using the AES-GCM algorithm. Encryption keys are generated locally in the browser and never transmitted to the server.
- **WebRTC Video and Audio Calls:** Low-latency, peer-to-peer voice and video calls with integrated signaling.
- **Real-time Messaging:** Instant message delivery via Socket.io, including typing indicators, delivery receipts, and read receipts.
- **Dynamic Group Chats:** Create and manage group conversations with admin roles, custom avatars, and member management.
- **Secure Authentication:** JWT-based session management with optional Google OAuth 2.0 integration.
- **Rich Media Sharing:** Share images, documents, and files with Cloudinary-backed storage (or local disk fallback).
- **Presence and Last Seen:** Real-time online status and precise last-seen timestamps.
- **Privacy Controls:** Block or unblock users to control interactions.
- **In-Chat Search:** Full-text search within conversations for quick information retrieval.
- **Interactive Polls:** Built-in polling support for group decision-making.

---

## Tech Stack

| Layer | Technology | Purpose |
|-------|------------|---------|
| Frontend | React 18 | Component-based UI library for building the chat interface |
| Frontend | Vite | Next-generation frontend build tool for fast development |
| Frontend | TailwindCSS | Utility-first CSS framework for rapid styling |
| Frontend | Framer Motion | Animation library for smooth UI transitions |
| Frontend | Socket.io Client | Real-time bidirectional event-based communication |
| Backend | Node.js | JavaScript runtime for the server-side application |
| Backend | Express | Web framework for building REST APIs |
| Backend | Socket.io Server | Real-time WebSocket engine for live messaging |
| Backend | JWT | JSON Web Tokens for secure stateless authentication |
| Backend | Multer | Middleware for handling multipart form data (file uploads) |
| Database | MongoDB Atlas | Cloud-hosted NoSQL database for users, chats, and messages |
| Database | Mongoose | MongoDB object modeling for Node.js |
| Caching / PubSub | Redis | In-memory data store used for horizontal scaling, presence tracking, and Socket.io pub/sub adapter (optional) |
| Media | Cloudinary | Cloud-based image and video management service (optional) |
| Auth | Google OAuth 2.0 | Third-party authentication provider (optional) |
| Real-time | WebRTC | Peer-to-peer protocol for voice and video calling |
| Crypto | Web Crypto API | Browser-native encryption for end-to-end security |

---

## System Architecture

```mermaid
flowchart TB
    subgraph Browser ["🌐 Browser — React + Vite"]
        direction TB
        UI["🖥️ UI Components\nSidebar · ChatWindow · CallView"]
        E2EE["🔐 End-to-End Encryption\nWeb Crypto API · AES-GCM"]
        SIO_C["⚡ Socket.io Client\nReal-time Events"]
        WR["📹 WebRTC\nP2P Audio / Video"]
    end

    subgraph Backend ["⚙️ Backend — Node.js + Express"]
        direction TB
        REST["🛣️ REST API\n/api/auth · /api/chats · /api/calls"]
        JWT["🔑 JWT Middleware\nAuth Guard"]
        SIO_S["⚡ Socket.io Server\nMessaging · Presence · Signaling"]
    end

    subgraph Cloud ["☁️ Cloud Services"]
        direction TB
        Atlas[("🍃 MongoDB Atlas\nUsers · Chats · Messages")]
        Cloudinary["🖼️ Cloudinary\nMedia Storage (optional)"]
        Google["🔵 Google OAuth 2.0\nSSO Login (optional)"]
    end

    subgraph Optional ["🔄 Optional: Horizontal Scaling"]
        Redis[("🟥 Redis\nPub/Sub · Presence TTL")]
    end

    UI -- "HTTP Requests" --> REST
    UI <--> SIO_C
    UI <--> E2EE
    UI <--> WR
    SIO_C <-- "WebSocket" --> SIO_S
    WR -- "P2P via Signaling" --> SIO_S
    REST --> JWT
    JWT --> REST
    REST <--> Atlas
    SIO_S <--> Atlas
    SIO_S <--> Redis
    UI -- "OAuth Login" --> Google
    UI -- "File Upload" --> Cloudinary
    REST -- "Media URL" --> Cloudinary
```

---

## Services and Ports

| Service | Port | Description |
|---------|------|-------------|
| Backend API | 4000 | Express server and Socket.io gateway |
| Frontend Dev | 5174 | Vite development server |
| MongoDB Atlas | Cloud | Managed cloud database — no local installation required |
| Redis | 6379 | In-memory cache and pub/sub broker (optional, for horizontal scaling) |

### Redis Usage

Redis is optional and only needed for production-grade horizontal scaling:

- **Socket.io Redis Adapter:** Enables broadcasting messages across multiple server instances using pub/sub. This allows you to run multiple Node.js processes behind a load balancer while maintaining real-time synchronization.
- **Presence Tracking:** Stores user online status with TTL (Time-To-Live) keys. When Redis is not configured, the app falls back to in-memory presence tracking automatically.
- **Horizontal Scaling:** Without Redis, the application runs in single-instance mode. Setting `REDIS_URL` activates multi-instance support.

---

## Getting Started

### Prerequisites

- Node.js 18 or higher
- A [MongoDB Atlas](https://www.mongodb.com/atlas) account (free tier works perfectly)
- Git

> **No Docker required.** The project connects directly to MongoDB Atlas, so no local database installation is needed (the included `docker-compose.yml` is optional if you prefer running MongoDB locally).

### Installation

1. Clone the repository:
   ```bash
   git clone https://github.com/SaiPreethiPujari/TalkFlow.git
   cd TalkFlow
   ```

2. Install all dependencies (root + server + client):
   ```bash
   npm run install:all
   ```

### Environment Variables

Create `.env` files in the `server` and `client` directories.

**Server (`server/.env`):**
```env
PORT=4000

# MongoDB Atlas — use a direct replica set URI for Node.js v22 compatibility on Windows
# Format: mongodb://user:pass@host1:port,host2:port,host3:port/dbname?ssl=true&replicaSet=...&authSource=admin
MONGODB_URI=your_mongodb_atlas_connection_string

JWT_SECRET=your_long_random_secret_here
CLIENT_URL=http://localhost:5174

# Redis — optional, only needed for multi-instance horizontal scaling
# Leave unset to run in single-instance mode (uses in-memory presence tracking)
# REDIS_URL=redis://127.0.0.1:6379

# Cloudinary — optional, for cloud media storage
# Leave unset to use local disk storage (server/uploads/)
# CLOUDINARY_CLOUD_NAME=your_cloud_name
# CLOUDINARY_API_KEY=your_api_key
# CLOUDINARY_API_SECRET=your_api_secret

# Google OAuth — optional
# GOOGLE_CLIENT_ID=your_google_client_id
```

**Client (`client/.env`):**
```env
VITE_API_URL=http://localhost:4000

# Google OAuth — optional
# VITE_GOOGLE_CLIENT_ID=your_google_client_id
```

> **MongoDB Atlas connection tip:** If you are on Windows with Node.js v22, use a direct replica set connection string instead of the `mongodb+srv://` URI to avoid SRV DNS resolution issues. You can find the individual host addresses in your Atlas cluster dashboard under **Connect → Drivers**.

### Running Locally

Start both the server and client in development mode:
```bash
npm run dev
```

Alternatively, start them individually in separate terminals:
```bash
npm run dev:server   # Backend on http://localhost:4000
npm run dev:client   # Frontend on http://localhost:5174
```

The application will be available at `http://localhost:5174` and the API at `http://localhost:4000`.

---

## Project Structure

### Backend (`server/src/`)

```
server/src/
├── config/              # External service configurations (Cloudinary, Redis, database)
├── controllers/         # Business logic for authentication, chats, messages, and calls
├── middleware/          # JWT authentication and file upload (Multer) logic
├── models/              # Mongoose schemas for User, Chat, Message, and Call entities
├── routes/              # REST API endpoint definitions
├── sockets/             # Real-time event handlers and WebRTC signaling logic
└── index.js             # Application entry point
```

### Frontend (`client/src/`)

```
client/src/
├── api/                 # Centralized HTTP client for backend communication
├── components/          # Reusable UI components (ChatWindow, Sidebar, CallView, etc.)
├── context/             # Global state management (Auth, Socket, Crypto, Theme)
├── pages/               # Top-level application views (Landing, ChatApp, Login)
├── utils/               # Helper functions, including E2EE encryption logic
├── App.jsx              # Route definitions
└── main.jsx             # Frontend entry point
```
