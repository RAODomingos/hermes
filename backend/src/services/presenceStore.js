// Presença do contato na conversa ("digitando"/"gravando áudio"), alimentada pelo webhook
// chat.presence da Orkesio. Em memória (processo único): expira sozinha — a própria API
// recomenda considerar encerrado após ~20s sem novo evento typing/recording.

const entries = new Map(); // conversationId -> { state, expiresAt }

function setPresence(conversationId, state, ttlMs = 20000) {
  if (!conversationId || (state !== 'typing' && state !== 'recording')) {
    clearPresence(conversationId);
    return;
  }
  entries.set(conversationId, { state, expiresAt: Date.now() + ttlMs });
}

function getPresence(conversationId) {
  const entry = entries.get(conversationId);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    entries.delete(conversationId);
    return null;
  }
  return entry.state;
}

function clearPresence(conversationId) {
  if (conversationId) entries.delete(conversationId);
}

// Presença interna: atendente digitando/gravando nesta conversa (para os outros atendentes)
const agentEntries = new Map(); // conversationId -> { userId, userName, state, expiresAt }

function setAgentPresence(conversationId, user, state, ttlMs = 15000) {
  if (!conversationId || !user?.id) return;
  if (state !== 'typing' && state !== 'recording') {
    clearAgentPresence(conversationId, user.id);
    return;
  }
  agentEntries.set(conversationId, { userId: user.id, userName: user.name || 'Atendente', state, expiresAt: Date.now() + ttlMs });
}

function getAgentPresence(conversationId, excludeUserId) {
  const entry = agentEntries.get(conversationId);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    agentEntries.delete(conversationId);
    return null;
  }
  if (excludeUserId && entry.userId === excludeUserId) return null;
  return { userId: entry.userId, userName: entry.userName, state: entry.state };
}

function clearAgentPresence(conversationId, userId) {
  const entry = agentEntries.get(conversationId);
  if (!entry) return;
  if (!userId || entry.userId === userId) agentEntries.delete(conversationId);
}

module.exports = { setPresence, getPresence, clearPresence, setAgentPresence, getAgentPresence, clearAgentPresence };
