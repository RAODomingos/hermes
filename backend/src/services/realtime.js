// Barramento de tempo real (SSE): publica eventos de mensagens/presença para as telas abertas.
// Em memória, processo único — suficiente para o CRM atual; escalar = trocar por Redis/pubsub.
const { EventEmitter } = require('events');

const bus = new EventEmitter();
bus.setMaxListeners(200);

function publish(type, payload = {}) {
  bus.emit('event', { type, ...payload, ts: Date.now() });
}

function subscribe(fn) {
  bus.on('event', fn);
  return () => bus.off('event', fn);
}

module.exports = { publish, subscribe };
