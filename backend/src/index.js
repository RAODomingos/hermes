require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { initSchema, seedIfEmpty } = require('./schema');
const { ping } = require('./db');

const authRoutes = require('./routes/auth');
const departmentRoutes = require('./routes/departments');
const userRoutes = require('./routes/users');
const conversationRoutes = require('./routes/conversations');
const reportRoutes = require('./routes/reports');
const settingsRoutes = require('./routes/settings');
const webhookRoutes = require('./routes/webhooks');
const tagRoutes = require('./routes/tags');
const contactRoutes = require('./routes/contacts');

const app = express();
const PORT = process.env.PORT || 3001;
const CLIENT_URL = process.env.CLIENT_URL || 'http://localhost:5173';

app.use(cors({
  credentials: true,
  origin(origin, cb) {
    if (!origin) return cb(null, true);
    let host = '';
    try { host = new URL(origin).hostname; } catch { /* ignore */ }
    const allowed =
      origin === CLIENT_URL ||
      host === 'localhost' || host === '127.0.0.1' ||
      host.endsWith('.ngrok-free.dev') || host.endsWith('.ngrok.app') || host.endsWith('.ngrok.io') ||
      host.endsWith('.trycloudflare.com');
    return cb(null, allowed);
  },
}));
// Webhook Orkesio ANTES do parser JSON: a assinatura HMAC usa o corpo cru.
app.use('/api/webhooks', webhookRoutes);
app.use(express.json({ limit: '30mb' })); // base64 de mídia (limite Orkesio ~32MB por requisição)

app.get('/api/health', async (_req, res) => {
  try {
    await ping();
    res.json({ ok: true, name: 'ChatZap API', db: 'mysql', ts: new Date().toISOString() });
  } catch (err) {
    res.status(500).json({ ok: false, name: 'ChatZap API', db: 'mysql', error: err.message });
  }
});

app.use('/api/auth', authRoutes);
app.use('/api/departments', departmentRoutes);
app.use('/api/users', userRoutes);
app.use('/api/conversations', conversationRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/tags', tagRoutes);
app.use('/api/contacts', contactRoutes);

app.use((req, res) => {
  res.status(404).json({ error: 'Rota não encontrada.' });
});

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: 'Erro interno do servidor.' });
});

async function start() {
  try {
    await ping();
    console.log('[db] Conectado ao MySQL.');
    await initSchema();
    await seedIfEmpty();
    app.listen(PORT, () => {
      console.log(`ChatZap API rodando em http://localhost:${PORT}`);
    });
  } catch (err) {
    console.error('[db] Falha ao iniciar:', err.message);
    process.exit(1);
  }
}

start();
