"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");

const TOKEN = process.env.TELEGRAM_BOT_TOKEN || "";
const API_URL = (process.env.ZYPHOR_API || process.env.ZYPHOR_API_URL || "").replace(/\/+$/, "");
const API_KEY = process.env.ZYPHOR_API_KEY || process.env.API_KEY || "";
const OWNER_ID = String(process.env.TELEGRAM_OWNER_ID || "");
const DATA_FILE = path.join(__dirname, "data.json");
const sessions = new Map();
let offset = 0;
let polling = false;
let notified = new Set();

if (!TOKEN) throw new Error("Configure TELEGRAM_BOT_TOKEN na hospedagem.");
if (!API_URL || !API_KEY) throw new Error("Configure ZYPHOR_API e ZYPHOR_API_KEY na hospedagem.");

async function saveState() {
  const temp = DATA_FILE + ".tmp";
  await fs.writeFile(temp, JSON.stringify({ notified: [...notified] }, null, 2), { mode: 0o600 });
  await fs.rename(temp, DATA_FILE);
}
async function loadState() {
  try {
    const data = JSON.parse(await fs.readFile(DATA_FILE, "utf8"));
    notified = new Set(Array.isArray(data.notified) ? data.notified : []);
  } catch (error) { if (error.code !== "ENOENT") console.error("[Telegram] Não foi possível ler data.json:", error.message); }
}
async function telegram(method, body = {}) {
  const response = await fetch("https://api.telegram.org/bot" + TOKEN + "/" + method, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(35000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.ok === false) throw new Error(result.description || "Telegram API HTTP " + response.status);
  return result.result;
}
async function api(pathname, method = "GET", body, isPublic = false) {
  const response = await fetch(API_URL + pathname, {
    method,
    headers: { ...(isPublic ? {} : { Authorization: "Bearer " + API_KEY }), ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.message || "API HTTP " + response.status);
    error.status = response.status;
    error.payload = result;
    throw error;
  }
  return result;
}
function html(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function homeKeyboard() {
  return { inline_keyboard: [
    [{ text: "Criar sala", callback_data: "menu:create" }, { text: "Meu saldo", callback_data: "menu:wallet" }],
    [{ text: "Comprar salas", callback_data: "menu:buy" }, { text: "Rotação", callback_data: "menu:rotation" }]
  ] };
}
function buyKeyboard() {
  return { inline_keyboard: [[5, 10, 25].map(q => ({ text: q + " salas", callback_data: "buy:" + q })) , [50, 100].map(q => ({ text: q + " salas", callback_data: "buy:" + q }))] };
}
async function send(chatId, text, reply_markup) {
  return telegram("sendMessage", { chat_id: chatId, text, parse_mode: "HTML", ...(reply_markup ? { reply_markup } : {}) });
}
async function wallet(userId) {
  return api("/v1/wallet/telegram/" + encodeURIComponent(String(userId)));
}

async function showBuyMenu(chatId) {
  const result = await api("/public/store", "GET", undefined, true);
  const store = result.store || {};
  if (!store.pixEnabled || Number(store.roomPrice) <= 0) {
    return send(chatId, "A loja ainda não está configurada pelo proprietário. Tente novamente mais tarde.");
  }
  return send(chatId, "Escolha quantas salas deseja comprar:", buyKeyboard());
}

async function showWallet(chatId, userId) {
  const result = await wallet(userId);
  await send(chatId, "<b>ZYPhor Salas — Meu saldo</b>\nVocê tem <b>" + result.balance + " salas</b> disponíveis.\nBônus inicial: 10 salas, concedido uma única vez.", homeKeyboard());
}
async function showModes(chatId, userId) {
  const balance = await wallet(userId);
  if (balance.balance < 1) {
    await send(chatId, "<b>Seu saldo acabou.</b>");
    await showBuyMenu(chatId);
    return;
  }
  const result = await api("/v1/modes?limit=100");
  const modes = Array.isArray(result.modes) ? result.modes : [];
  if (!modes.length) { await send(chatId, "Ainda não existem modos cadastrados."); return; }
  const buttons = modes.slice(0, 24).map(mode => [{ text: String(mode.name || mode.id).slice(0, 60), callback_data: "mode:" + mode.id }]);
  await send(chatId, "<b>ZYPhor Salas — Criar sala</b>\nSaldo disponível: " + balance.balance + "\nEscolha o modo:", { inline_keyboard: buttons });
}
async function createPurchase(chatId, userId, quantity) {
  const result = await api("/public/purchases", "POST", { userId: String(userId), platform: "telegram", quantity }, true);
  await send(chatId,
    "<b>ZYPhor Salas — Pix gerado</b>\nPacote: <b>" + quantity + " salas</b>\nValor: <b>R$ " + Number(result.purchase.amount).toFixed(2).replace(".", ",") + "</b>\nPedido: <code>" + result.purchase.id + "</code>\n\nCopie o Pix copia e cola abaixo e pague no aplicativo do banco:\n<code>" + html(result.pixCopyPaste) + "</code>\n\nO saldo será creditado após a conferência do pagamento pelo proprietário.");
}
async function ownerPanel(chatId, userId) {
  if (!OWNER_ID || String(userId) !== OWNER_ID) { await send(chatId, "Acesso negado."); return; }
  const result = await api("/v1/store");
  const store = result.store || {};
  await send(chatId, "<b>ZYPhor Salas — Owner Panel</b>\nPreço por sala: R$ " + Number(store.roomPrice || 0).toFixed(2).replace(".", ",") + "\nPix: " + (store.pixEnabled ? "Configurado" : "Não configurado"),
    { inline_keyboard: [
      [{ text: "Definir preço", callback_data: "owner:price" }, { text: "Configurar Pix", callback_data: "owner:pix" }],
      [{ text: "Compras pendentes", callback_data: "owner:pending" }]
    ] });
}
async function showPending(chatId) {
  const result = await api("/v1/purchases");
  const pending = (result.purchases || []).filter(item => item.status === "pending").slice(0, 8);
  if (!pending.length) { await send(chatId, "Não há compras pendentes."); return; }
  for (const item of pending) {
    await send(chatId, "<b>Pedido</b> <code>" + item.id + "</code>\nPlataforma: " + item.platform + "\nUsuário: <code>" + item.userId + "</code>\nQuantidade: " + item.quantity + "\nValor: R$ " + Number(item.amount).toFixed(2).replace(".", ","),
      { inline_keyboard: [[
        { text: "Confirmar pagamento", callback_data: "owner:approve:" + item.id },
        { text: "Recusar", callback_data: "owner:reject:" + item.id }
      ]] });
  }
}
async function handleCallback(query) {
  const chatId = query.message.chat.id;
  const userId = query.from.id;
  const data = String(query.data || "");
  await telegram("answerCallbackQuery", { callback_query_id: query.id });
  if (data === "menu:create") return showModes(chatId, userId);
  if (data === "menu:wallet") return showWallet(chatId, userId);
  if (data === "menu:buy") return showBuyMenu(chatId);
  if (data === "menu:rotation") {
    const result = await api("/public/rotation", "GET", undefined, true);
    const rotation = result.rotation || {};
    return send(chatId, "<b>Rotação ZYPhor</b>\nAtual: " + html(rotation.currentMode?.name || "Não definido") + "\nPróximo: " + html(rotation.nextMode?.name || "Não definido") + "\nAutomática: " + (rotation.enabled ? "Ativada" : "Pausada"));
  }
  if (data.startsWith("buy:")) return createPurchase(chatId, userId, Number(data.slice(4)));
  if (data.startsWith("mode:")) {
    const modeId = data.slice(5);
    sessions.set(String(userId), { step: "room", modeId });
    return send(chatId, "<b>Modo selecionado:</b> " + html(modeId) + "\nEnvie os dados da sala em uma única mensagem neste formato:\n<code>ID_DA_SALA | SENHA | CAPACIDADE</code>\nExemplo: <code>123456 | abc123 | 48</code>");
  }
  if (data.startsWith("owner:")) {
    if (!OWNER_ID || String(userId) !== OWNER_ID) return send(chatId, "Acesso negado.");
    const action = data.slice(6);
    if (action === "price") { sessions.set(String(userId), { step: "owner-price" }); return send(chatId, "Envie o novo preço por sala em reais. Exemplo: <code>1.50</code>"); }
    if (action === "pix") { sessions.set(String(userId), { step: "owner-pix-key" }); return send(chatId, "Envie a chave Pix que receberá os pagamentos."); }
    if (action === "pending") return showPending(chatId);
    const match = action.match(/^(approve|reject):([0-9a-f-]{36})$/i);
    if (match) {
      const result = await api("/v1/purchases/" + match[2] + "/" + match[1], "POST", {});
      if (match[1] === "approve" && result.purchase.platform === "telegram") {
        await send(result.purchase.userId, "Pagamento confirmado! Foram adicionadas " + result.purchase.quantity + " salas ao seu saldo.");
        notified.add(result.purchase.id);
        await saveState();
      }
      return send(chatId, match[1] === "approve" ? "Compra confirmada e saldo creditado." : "Compra recusada.");
    }
  }
}
async function handleMessage(message) {
  if (!message || !message.from || message.from.is_bot || !message.text) return;
  const chatId = message.chat.id, userId = message.from.id;
  const text = message.text.trim();
  if (text === "/start" || text === "/help") {
    return send(chatId, "<b>ZYPhor Salas</b>\nGerencie suas salas, consulte saldo e compre novos pacotes.", homeKeyboard());
  }
  if (text === "/saldo") return showWallet(chatId, userId);
  if (text === "/comprar") return showBuyMenu(chatId);
  if (text === "/criar") return showModes(chatId, userId);
  if (text === "/rotacao") {
    const result = await api("/public/rotation", "GET", undefined, true);
    const rotation = result.rotation || {};
    return send(chatId, "Rotação atual: " + html(rotation.currentMode?.name || "Não definido") + "\nPróxima: " + html(rotation.nextMode?.name || "Não definido"));
  }
  if (text === "/painel" || text === "/owner") return ownerPanel(chatId, userId);
  if (/^!c\s+/i.test(text)) {
    const requested = text.replace(/^!c\s+/i, "").trim();
    const result = await api("/v1/modes?limit=100");
    const modes = Array.isArray(result.modes) ? result.modes : [];
    const mode = modes.find(item => String(item.id).toLowerCase() === requested.toLowerCase() || String(item.name).toLowerCase() === requested.toLowerCase());
    if (!mode) return send(chatId, "Modo não encontrado. Confira o nome/ID no painel.");
    sessions.set(String(userId), { step: "room", modeId: mode.id });
    return send(chatId, "Modo " + html(mode.name || mode.id) + " selecionado.\nEnvie: <code>ID_DA_SALA | SENHA | CAPACIDADE</code>");
  }
  const session = sessions.get(String(userId));
  if (!session) return;
  if (session.step === "room") {
    const parts = text.split("|").map(item => item.trim());
    const capacity = Number(parts[2]);
    if (parts.length !== 3 || !parts[0] || !parts[1] || !Number.isInteger(capacity) || capacity < 2 || capacity > 100) {
      return send(chatId, "Formato inválido. Envie: <code>ID_DA_SALA | SENHA | CAPACIDADE</code>");
    }
    try {
      const result = await api("/v1/rooms", "POST", {
        modeId: session.modeId, serverName: message.chat.title || "Telegram", creatorId: String(userId),
        roomCode: parts[0], password: parts[1], capacity, platform: "telegram"
      });
      sessions.delete(String(userId));
      return send(chatId, "<b>Sala registrada!</b>\nModo: " + html(session.modeId) + "\nID: " + html(parts[0]) + "\nSaldo restante: " + result.balance);
    } catch (error) {
      if (error.status === 402) { await send(chatId, "Seu saldo acabou."); return showBuyMenu(chatId); }
      return send(chatId, "Não foi possível registrar: " + html(error.message));
    }
  }
  if (session.step === "owner-price") {
    if (!OWNER_ID || String(userId) !== OWNER_ID) return sessions.delete(String(userId));
    const price = Number(text.replace(",", "."));
    if (!Number.isFinite(price) || price < 0.01 || price > 10000) return send(chatId, "Preço inválido. Use um valor entre 0,01 e 10000.");
    await api("/v1/store", "PUT", { roomPrice: price });
    sessions.delete(String(userId));
    return send(chatId, "Preço por sala atualizado.");
  }
  if (session.step === "owner-pix-key") {
    sessions.set(String(userId), { step: "owner-pix-receiver", pixKey: text });
    return send(chatId, "Agora envie o nome do recebedor.");
  }
  if (session.step === "owner-pix-receiver") {
    sessions.set(String(userId), { step: "owner-pix-city", pixKey: session.pixKey, pixReceiver: text });
    return send(chatId, "Agora envie a cidade do recebedor (sem acentos).");
  }
  if (session.step === "owner-pix-city") {
    await api("/v1/store", "PUT", { pixKey: session.pixKey, pixReceiver: session.pixReceiver, pixCity: text });
    sessions.delete(String(userId));
    return send(chatId, "Dados Pix atualizados na API.");
  }
}
async function notifyPaidPurchases() {
  try {
    const result = await api("/v1/purchases");
    for (const item of result.purchases || []) {
      if (item.platform !== "telegram" || item.status !== "paid" || notified.has(item.id)) continue;
      try {
        await send(item.userId, "Pagamento confirmado! Foram adicionadas " + item.quantity + " salas ao seu saldo ZYPhor.");
        notified.add(item.id);
        await saveState();
      } catch (error) { console.error("[Telegram] Não consegui notificar compra", item.id, error.message); }
    }
  } catch (error) { console.error("[Telegram] Falha ao verificar pagamentos:", error.message); }
}
async function main() {
  await loadState();
  console.log("[ZYPhor Salas Telegram] Bot iniciado. Polling ativo.");
  setInterval(() => { void notifyPaidPurchases(); }, 15000);
  while (true) {
    if (polling) continue;
    polling = true;
    try {
      const updates = await telegram("getUpdates", { offset, timeout: 25, allowed_updates: ["message", "callback_query"] });
      for (const update of updates || []) {
        offset = update.update_id + 1;
        try {
          if (update.callback_query) await handleCallback(update.callback_query);
          else if (update.message) await handleMessage(update.message);
        } catch (error) {
          console.error("[Telegram] Erro ao processar atualização:", error.message);
          const chatId = update.message?.chat?.id || update.callback_query?.message?.chat?.id;
          if (chatId) await send(chatId, "Ocorreu um erro ao processar. Tente novamente.").catch(() => {});
        }
      }
    } catch (error) {
      console.error("[Telegram] Polling falhou:", error.message);
      await new Promise(resolve => setTimeout(resolve, 3000));
    } finally { polling = false; }
  }
}
main().catch(error => { console.error("[ZYPhor Salas Telegram] Falha fatal:", error); process.exit(1); });
