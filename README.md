# ChatZap CRM

MVP de um **CRM de atendimento para WhatsApp** com multi-departamentos, login e relatórios.

## Stack

- **Frontend:** Vue 3 + Vite + Tailwind CSS + daisyUI + Lucide Icons
- **Backend:** Node.js + Express + JWT + banco local em JSON (sem dependência externa)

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

### 1) Backend

```bash
cd backend
npm install
npm run dev
```

API em: `http://localhost:3001`

### 2) Frontend

Em outro terminal:

```bash
cd frontend
npm install
npm run dev
```

App em: `http://localhost:5173`

## Credenciais de demonstração

- **Admin:** `admin@chatzap.com` / `123456`
- **Atendente:** `carlos@chatzap.com` / `123456`

> O banco local é criado automaticamente em `backend/data/db.json` no primeiro start, com dados de exemplo.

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
