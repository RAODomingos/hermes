const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { pool } = require('./db');

async function initSchema() {
  const conn = await pool.getConnection();
  try {
    await conn.query(`CREATE TABLE IF NOT EXISTS departments (
      id CHAR(36) NOT NULL PRIMARY KEY,
      name VARCHAR(120) NOT NULL,
      color VARCHAR(20) NOT NULL DEFAULT '#3b82f6',
      description VARCHAR(255) NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

    await conn.query(`CREATE TABLE IF NOT EXISTS users (
      id CHAR(36) NOT NULL PRIMARY KEY,
      name VARCHAR(120) NOT NULL,
      email VARCHAR(160) NOT NULL UNIQUE,
      password VARCHAR(255) NOT NULL,
      role ENUM('admin','agent') NOT NULL DEFAULT 'agent',
      department_id CHAR(36) NULL,
      avatar VARCHAR(500) NULL,
      active TINYINT(1) NOT NULL DEFAULT 1,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_users_department FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

    await conn.query(`CREATE TABLE IF NOT EXISTS conversations (
      id CHAR(36) NOT NULL PRIMARY KEY,
      contact_name VARCHAR(120) NOT NULL,
      contact_phone VARCHAR(40) NOT NULL,
      department_id CHAR(36) NULL,
      assigned_to CHAR(36) NULL,
      status ENUM('open','pending','closed') NOT NULL DEFAULT 'open',
      last_message TEXT NULL,
      last_message_at DATETIME NULL,
      unread INT NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_conv_department FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL,
      CONSTRAINT fk_conv_assigned FOREIGN KEY (assigned_to) REFERENCES users(id) ON DELETE SET NULL,
      INDEX idx_conv_status (status),
      INDEX idx_conv_dept (department_id),
      INDEX idx_conv_last (last_message_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

    await conn.query(`CREATE TABLE IF NOT EXISTS messages (
      id CHAR(36) NOT NULL PRIMARY KEY,
      conversation_id CHAR(36) NOT NULL,
      sender ENUM('contact','agent') NOT NULL,
      sender_name VARCHAR(120) NOT NULL,
      text TEXT NOT NULL,
      timestamp DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_msg_conv FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
      INDEX idx_msg_conv_time (conversation_id, timestamp)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

    await conn.query(`CREATE TABLE IF NOT EXISTS settings (
      \`key\` VARCHAR(100) NOT NULL PRIMARY KEY,
      value JSON NOT NULL,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

    await conn.query(`CREATE TABLE IF NOT EXISTS tags (
      id CHAR(36) NOT NULL PRIMARY KEY,
      name VARCHAR(60) NOT NULL,
      color VARCHAR(20) NOT NULL DEFAULT '#7269ef',
      description VARCHAR(255) NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_tags_name (name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

    await conn.query(`CREATE TABLE IF NOT EXISTS whatsapp_connections (
      id CHAR(36) NOT NULL PRIMARY KEY,
      name VARCHAR(120) NOT NULL,
      server_url VARCHAR(255) NOT NULL,
      inbox_id VARCHAR(120) NOT NULL,
      inbox_token VARCHAR(255) NOT NULL,
      admin_token VARCHAR(255) NULL,
      webhook_secret VARCHAR(120) NULL,
      enabled TINYINT(1) NOT NULL DEFAULT 1,
      auto_send TINYINT(1) NOT NULL DEFAULT 1,
      department_id CHAR(36) NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      CONSTRAINT fk_wa_conn_department FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL,
      INDEX idx_wa_conn_inbox (inbox_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

    // add external ids for WhatsApp integration (safe if already exists)
    const [col] = await conn.query("SHOW COLUMNS FROM conversations LIKE 'external_chat_id'");
    if (col.length === 0) {
      await conn.query("ALTER TABLE conversations ADD COLUMN external_chat_id VARCHAR(191) NULL, ADD INDEX idx_conv_external (external_chat_id)");
    }
    const [col2] = await conn.query("SHOW COLUMNS FROM messages LIKE 'external_message_id'");
    if (col2.length === 0) {
      await conn.query("ALTER TABLE messages ADD COLUMN external_message_id VARCHAR(191) NULL, ADD INDEX idx_msg_external (external_message_id)");
    }
    const [col3] = await conn.query("SHOW COLUMNS FROM conversations LIKE 'whatsapp_connection_id'");
    if (col3.length === 0) {
      await conn.query("ALTER TABLE conversations ADD COLUMN whatsapp_connection_id CHAR(36) NULL, ADD INDEX idx_conv_wa_conn (whatsapp_connection_id)");
    }

    // --- Orkesio multi-conexão: cache de status da inbox + ids externos ---
    const ensureColumn = async (table, column, ddl) => {
      const [cols] = await conn.query(`SHOW COLUMNS FROM ${table} LIKE '${column}'`);
      if (cols.length === 0) await conn.query(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    };

    // --- Painel do cliente: e-mail, foto, comentário interno (por cliente/telefone) e tags (por conversa) ---
    await ensureColumn('conversations', 'contact_email', "contact_email VARCHAR(160) NULL");
    await ensureColumn('conversations', 'contact_avatar_url', "contact_avatar_url VARCHAR(500) NULL");
    await ensureColumn('conversations', 'customer_note', "customer_note TEXT NULL");
    await ensureColumn('conversations', 'tags', "tags TEXT NULL");
    await ensureColumn('conversations', 'chatbot', "chatbot TINYINT(1) NOT NULL DEFAULT 0");
    await ensureColumn('whatsapp_connections', 'remote_name', "remote_name VARCHAR(120) NULL");
    await ensureColumn('whatsapp_connections', 'status', "status VARCHAR(30) NOT NULL DEFAULT 'disconnected'");
    await ensureColumn('whatsapp_connections', 'reason', "reason VARCHAR(60) NULL");
    await ensureColumn('whatsapp_connections', 'phone', "phone VARCHAR(40) NULL");
    await ensureColumn('whatsapp_connections', 'profile_name', "profile_name VARCHAR(160) NULL");
    await ensureColumn('whatsapp_connections', 'profile_picture_url', "profile_picture_url VARCHAR(500) NULL");
    await ensureColumn('whatsapp_connections', 'platform', "platform VARCHAR(40) NULL");
    await ensureColumn('whatsapp_connections', 'is_business', "is_business TINYINT(1) NULL");
    await ensureColumn('whatsapp_connections', 'webhook_id', "webhook_id VARCHAR(60) NULL");
    await ensureColumn('whatsapp_connections', 'last_status_at', "last_status_at DATETIME NULL");
    await ensureColumn('messages', 'external_status', "external_status VARCHAR(30) NULL");

    // --- Atendimento: mídia, editar/excluir/fixar mensagem ---
    await ensureColumn('messages', 'wa_type', "wa_type VARCHAR(30) NOT NULL DEFAULT 'text'");
    await ensureColumn('messages', 'media_url', "media_url VARCHAR(2000) NULL");
    await ensureColumn('messages', 'mime_type', "mime_type VARCHAR(120) NULL");
    await ensureColumn('messages', 'filename', "filename VARCHAR(255) NULL");
    await ensureColumn('messages', 'media_size', "media_size INT NULL");
    await ensureColumn('messages', 'pinned', "pinned TINYINT(1) NOT NULL DEFAULT 0");
    await ensureColumn('messages', 'pinned_until', "pinned_until DATETIME NULL");
    await ensureColumn('messages', 'edited_at', "edited_at DATETIME NULL");
    await ensureColumn('messages', 'deleted', "deleted TINYINT(1) NOT NULL DEFAULT 0");
    // --- Reações (emoji) e responder/citar mensagem ---
    await ensureColumn('messages', 'reaction', "reaction VARCHAR(16) NULL");
    await ensureColumn('messages', 'reply_to_id', "reply_to_id CHAR(36) NULL");
    await ensureColumn('messages', 'reply_to_text', "reply_to_text VARCHAR(500) NULL");
    await ensureColumn('messages', 'reply_to_sender_name', "reply_to_sender_name VARCHAR(120) NULL");
    await ensureColumn('messages', 'contact_payload', "contact_payload TEXT NULL");
    await ensureColumn('messages', 'send_error', "send_error VARCHAR(500) NULL");

    // --- Atendimento: política de conversa por setor/departamento (null = padrão global) ---
    await ensureColumn('departments', 'session_mode', "session_mode VARCHAR(20) NULL");
    await ensureColumn('departments', 'reopen_after_hours', "reopen_after_hours INT NULL");

    // --- Atendimento: política de conversa por conexão (null = global) ---
    await ensureColumn('whatsapp_connections', 'session_mode', "session_mode VARCHAR(20) NULL");
    await ensureColumn('whatsapp_connections', 'reopen_after_hours', "reopen_after_hours INT NULL");

    // unicidade da inbox dentro do servidor (impede importar a mesma 2x)
    const [idx] = await conn.query("SHOW INDEX FROM whatsapp_connections WHERE Key_name = 'uq_wa_conn_server_inbox'");
    if (idx.length === 0) {
      try {
        await conn.query("ALTER TABLE whatsapp_connections ADD UNIQUE INDEX uq_wa_conn_server_inbox (server_url, inbox_id)");
      } catch (e) {
        console.warn('[schema] unique (server_url,inbox_id) nao criada:', e.message);
      }
    }
    const [idx2] = await conn.query("SHOW INDEX FROM conversations WHERE Key_name = 'idx_conv_conn_external'");
    if (idx2.length === 0) {
      await conn.query("ALTER TABLE conversations ADD INDEX idx_conv_conn_external (whatsapp_connection_id, external_chat_id)");
    }
    const [idx3] = await conn.query("SHOW INDEX FROM messages WHERE Key_name = 'idx_msg_conv_external'");
    if (idx3.length === 0) {
      await conn.query("ALTER TABLE messages ADD INDEX idx_msg_conv_external (conversation_id, external_message_id)");
    }

    // idempotência de eventos de webhook (Standard Webhooks: mesmo id nas retentativas)
    await conn.query(`CREATE TABLE IF NOT EXISTS webhook_events (
      event_id VARCHAR(80) NOT NULL PRIMARY KEY,
      connection_id CHAR(36) NULL,
      event_type VARCHAR(60) NULL,
      processed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_webhook_events_conn (connection_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  } finally {
    conn.release();
  }
}

function uuid() {
  return crypto.randomUUID();
}

async function seedIfEmpty() {
  const [[{ count }]] = await pool.query('SELECT COUNT(*) as count FROM users');
  if (count > 0) return;

  const now = new Date();
  const ago = (min) => new Date(now.getTime() - min * 60000);

  const departments = [
    { id: uuid(), name: 'Comercial', color: '#22c55e', description: 'Vendas e propostas', created_at: ago(5000) },
    { id: uuid(), name: 'Suporte', color: '#3b82f6', description: 'Suporte técnico e pós-venda', created_at: ago(5000) },
    { id: uuid(), name: 'Financeiro', color: '#f59e0b', description: 'Cobranças e faturas', created_at: ago(5000) },
  ];

  for (const d of departments) {
    await pool.execute(
      'INSERT INTO departments (id, name, color, description, created_at) VALUES (:id,:name,:color,:description,:created_at)',
      d
    );
  }

  const adminId = uuid();
  const agent1Id = uuid();
  const agent2Id = uuid();
  const password = bcrypt.hashSync('123456', 10);

  const users = [
    { id: adminId, name: 'Ana Souza', email: 'admin@chatzap.com', password, role: 'admin', department_id: null, avatar: '', active: 1, created_at: ago(5000) },
    { id: agent1Id, name: 'Carlos Lima', email: 'carlos@chatzap.com', password, role: 'agent', department_id: departments[0].id, avatar: '', active: 1, created_at: ago(4000) },
    { id: agent2Id, name: 'Juliana Alves', email: 'juliana@chatzap.com', password, role: 'agent', department_id: departments[1].id, avatar: '', active: 1, created_at: ago(4000) },
  ];

  for (const u of users) {
    await pool.execute(
      `INSERT INTO users (id,name,email,password,role,department_id,avatar,active,created_at)
       VALUES (:id,:name,:email,:password,:role,:department_id,:avatar,:active,:created_at)`,
      u
    );
  }

  const conversations = [
    { id: uuid(), contact_name: 'Mariana Costa', contact_phone: '+55 11 98888-1001', department_id: departments[0].id, assigned_to: agent1Id, status: 'open', last_message: 'Oi! Quero saber mais sobre o plano Pro.', last_message_at: ago(5), unread: 2, created_at: ago(120) },
    { id: uuid(), contact_name: 'Pedro Henrique', contact_phone: '+55 21 97777-2042', department_id: departments[1].id, assigned_to: agent2Id, status: 'pending', last_message: 'Meu acesso parou de funcionar hoje cedo.', last_message_at: ago(25), unread: 1, created_at: ago(200) },
    { id: uuid(), contact_name: 'Loja Estrela', contact_phone: '+55 31 96666-8899', department_id: departments[2].id, assigned_to: adminId, status: 'open', last_message: 'Conseguem reenviar a fatura de abril?', last_message_at: ago(60), unread: 0, created_at: ago(300) },
    { id: uuid(), contact_name: 'Rafael Torres', contact_phone: '+55 41 95555-3322', department_id: departments[0].id, assigned_to: agent1Id, status: 'closed', last_message: 'Perfeito, obrigado pelo atendimento!', last_message_at: ago(1440), unread: 0, created_at: ago(2000) },
    { id: uuid(), contact_name: 'Fernanda Rocha', contact_phone: '+55 51 94444-7711', department_id: departments[1].id, assigned_to: null, status: 'open', last_message: 'Olá, preciso de ajuda com a integração.', last_message_at: ago(2), unread: 1, created_at: ago(10) },
  ];

  for (const c of conversations) {
    await pool.execute(
      `INSERT INTO conversations (id,contact_name,contact_phone,department_id,assigned_to,status,last_message,last_message_at,unread,created_at)
       VALUES (:id,:contact_name,:contact_phone,:department_id,:assigned_to,:status,:last_message,:last_message_at,:unread,:created_at)`,
      c
    );
  }

  const messages = [];
  const push = (conversation_id, sender, sender_name, text, minutesAgo) => {
    messages.push({ id: uuid(), conversation_id, sender, sender_name, text, timestamp: ago(minutesAgo) });
  };

  push(conversations[0].id, 'contact', conversations[0].contact_name, 'Olá, boa tarde!', 120);
  push(conversations[0].id, 'agent', 'Carlos Lima', 'Boa tarde, Mariana! Como posso ajudar?', 118);
  push(conversations[0].id, 'contact', conversations[0].contact_name, 'Vi o anúncio de vocês no Instagram.', 30);
  push(conversations[0].id, 'contact', conversations[0].contact_name, 'Oi! Quero saber mais sobre o plano Pro.', 5);

  push(conversations[1].id, 'contact', conversations[1].contact_name, 'Bom dia, estou com um problema.', 200);
  push(conversations[1].id, 'agent', 'Juliana Alves', 'Bom dia, Pedro! Pode descrever o que aconteceu?', 190);
  push(conversations[1].id, 'contact', conversations[1].contact_name, 'Meu acesso parou de funcionar hoje cedo.', 25);

  push(conversations[2].id, 'contact', conversations[2].contact_name, 'Olá, tudo bem?', 300);
  push(conversations[2].id, 'agent', 'Ana Souza', 'Tudo ótimo! Em que posso ajudar?', 290);
  push(conversations[2].id, 'contact', conversations[2].contact_name, 'Conseguem reenviar a fatura de abril?', 60);
  push(conversations[2].id, 'agent', 'Ana Souza', 'Claro, vou reenviar agora mesmo para o seu e-mail.', 55);

  push(conversations[3].id, 'contact', conversations[3].contact_name, 'Quero fechar o plano Básico.', 2000);
  push(conversations[3].id, 'agent', 'Carlos Lima', 'Ótima escolha! Vou te enviar o link de pagamento.', 1990);
  push(conversations[3].id, 'contact', conversations[3].contact_name, 'Perfeito, obrigado pelo atendimento!', 1440);

  push(conversations[4].id, 'contact', conversations[4].contact_name, 'Olá, preciso de ajuda com a integração.', 2);

  for (const m of messages) {
    await pool.execute(
      `INSERT INTO messages (id,conversation_id,sender,sender_name,text,timestamp)
       VALUES (:id,:conversation_id,:sender,:sender_name,:text,:timestamp)`,
      m
    );
  }

  console.log('[seed] MySQL populado com dados de demonstração.');
  console.log('[seed] Login: admin@chatzap.com / 123456');
}

module.exports = { initSchema, seedIfEmpty };
