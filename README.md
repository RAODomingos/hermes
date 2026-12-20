# ChatZap CRM

MVP de um **CRM de atendimento para WhatsApp** com multi-departamentos, login e relatórios.

## Stack

- **Frontend:** Vue 3 + Vite + Tailwind CSS + daisyUI + Lucide Icons
- **Backend:** Node.js + Express + JWT + MySQL (modelo em `backend/src/schema.js`, criado/atualizado automaticamente na subida)

## Estrutura

```text
chatzap/
  backend/    # API REST (Node/Express)
  frontend/   # Aplicação web (Vue)
```

## Funcionalidades (MVP)

- Login com autenticação JWT
- Painel (dashboard) com indicadores do atendimento
- Atendimentos (conversas estilo WhatsApp) com filtros por status/departamento
- Multi-departamentos (cadastro, edição e vínculo com conversas/usuários)
- Gestão de equipe (usuários/admin/atendentes)
- Relatórios por período, por departamento e por atendente + exportação CSV

## Como rodar

### Pré-requisitos

- Node.js 20+
- MySQL 8 (criar o banco antes — as tabelas são criadas automaticamente pelo backend):

```sql
CREATE DATABASE chatzap CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

### 1) Backend

```bash
cd backend
cp .env.example .env   # ajuste DB_*, JWT_SECRET e ORKESIO_*
npm install
npm run dev
```

API em: `http://localhost:3001` (na subida, `initSchema()` cria/atualiza todas as tabelas — sem SQL manual)

### 2) Frontend

Em outro terminal:

```bash
cd frontend
npm install
npm run dev
```

App em: `http://localhost:5173` (o Vite faz proxy de `/api` para `localhost:3001`)

## Credenciais de demonstração

- **Admin:** `admin@chatzap.com` / `123456`
- **Atendente:** `carlos@chatzap.com` / `123456`

> O modelo do banco (`backend/src/schema.js`) roda automaticamente no primeiro start (`initSchema` idempotente: cria tabelas/colunas/índices que faltarem). Os dados de demonstração acima são inseridos apenas se a tabela de usuários estiver vazia.

## WhatsApp (Orkesio) — múltiplas conexões

Documentação: https://orkesio.com/docs/

Modelo da API: o **servidor** Orkesio (URL + Admin Token, só no `backend/.env`) cria
**inboxes** (`POST /inbox/create`); cada inbox é um número de WhatsApp, com seu
próprio token. O ChatZap guarda N conexões (`whatsapp_connections`) em Configurações → Canais.

```env
# backend/.env (nível servidor)
ORKESIO_SERVER_URL=https://seu-subdominio.orkesio.dev
ORKESIO_ADMIN_TOKEN=...
ORKESIO_WEBHOOK_PUBLIC_URL=https://meu-crm.exemplo.com/api/webhooks/orkesio
```

Fluxo por conexão: **Nova conexão** (cria a inbox no Orkesio e guarda o token dela)
ou **Importar existente** (inbox já criada no painel: id + token dela) → **Conectar (QR)**
ou parear por código → **Registrar webhook** (aponta a inbox para
`/api/webhooks/orkesio?connectionId=<id>`, com assinatura HMAC verificada no receptor) →
**Sincronizar conversas**. Cada conversa fica vinculada à sua conexão: o envio de
resposta usa a conexão da conversa (ou a do departamento / a primeira ativa).

**Atendimento:** em Configurações → Atendimento dá para escolher o comportamento
da conversa — **única** (fechada nunca reabre), **reabrir em 2h** (janela configurável;
depois dela abre conversa nova) ou **contínua** — global ou por conexão.
Nas conversas: enviar foto/vídeo/áudio/voz/documento (arquivo salvo localmente e
enviado via `POST /messages` da Orkesio), editar (`PATCH /messages`), apagar para
todos (`DELETE /messages/{id}`) e fixar por 1/7/30 dias (`POST /messages/pin`),
tudo refletido também pelo evento `message.updated` do webhook.

## Próximos passos (evolução)

- Integração real com WhatsApp (API oficial / provider)
- WebSocket para atualização em tempo real
- Filas, SLA e transferência de atendimento
- Tags, notas internas e templates de mensagem
- Permissões por departamento
- Banco de dados (PostgreSQL) e migrations
- Upload de mídia e anexos
