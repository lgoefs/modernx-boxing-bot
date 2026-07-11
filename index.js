// ModernX Boxing — Telegram bot (Railway host, Google Sheet database)
// Smooth transport: real HTTPS webhook returning 200 (no Apps Script 302 lag).
// Data lives in the master Google Sheet, reached through the Apps Script data API.
//
// Required environment variables (set in Railway):
//   BOT_TOKEN       - Telegram bot token from BotFather
//   ADMIN_CHAT_ID   - your Telegram numeric chat id (admin CRM access)
//   GAS_URL         - the Apps Script web-app /exec URL (data API)
//   API_SECRET      - shared secret, must match the Apps Script script property
//   WEBHOOK_URL     - the public Railway URL (e.g. https://xxx.up.railway.app)
//   PORT            - provided automatically by Railway

import express from 'express';
import { Telegraf, Markup } from 'telegraf';

const BOT_TOKEN = process.env.BOT_TOKEN;
const ADMIN_CHAT_ID = String(process.env.ADMIN_CHAT_ID || '');
const GAS_URL = process.env.GAS_URL;
const API_SECRET = process.env.API_SECRET;
const WEBHOOK_URL = process.env.WEBHOOK_URL
  || (process.env.RAILWAY_PUBLIC_DOMAIN ? 'https://' + process.env.RAILWAY_PUBLIC_DOMAIN : undefined);
const PORT = process.env.PORT || 3000;

const bot = new Telegraf(BOT_TOKEN);

// ---------------------------- data layer (master sheet via Apps Script) ----------------------------

const cache = new Map(); // tab -> { at, rows }
const TTL = 60 * 1000;

async function getTab(name) {
  const hit = cache.get(name);
  if (hit && Date.now() - hit.at < TTL) return hit.rows;
  const url = `${GAS_URL}?action=tab&name=${encodeURIComponent(name)}&secret=${encodeURIComponent(API_SECRET)}`;
  const r = await fetch(url, { redirect: 'follow' });
  const j = await r.json();
  const rows = j.ok ? j.rows : [];
  cache.set(name, { at: Date.now(), rows });
  return rows;
}

async function logTicket(row) {
  try {
    await fetch(GAS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'follow',
      body: JSON.stringify({ action: 'logTicket', secret: API_SECRET, row })
    });
  } catch (e) { console.error('logTicket failed', e); }
}

// ---------------------------- language layer ----------------------------

const lang = new Map(); // chatId -> 'en' | 'vi'
const getLang = (id) => lang.get(String(id)) || 'en';
const setLang = (id, l) => lang.set(String(id), l);

const T = {
  en: {
    choose: 'Choose your language / Chọn ngôn ngữ:',
    welcome: "Welcome to *ModernX Boxing*, Hanoi's modern boxing gym!\n\nAsk me anything: prices, schedule, trial week, location...\nUse the menu below anytime.",
    menu_title: '*Main menu* — pick an option:',
    btn_today: "Today's classes", btn_price: 'Prices', btn_trial: 'Free trial', btn_loc: 'Location', btn_lang: '🌐 Language',
    trial: 'Great choice! Our *free trial week* includes all group classes + free glove rental.\n\nReply with your *name + phone number* and preferred start day — our team will confirm within a few hours.',
    booking: 'Booking request received! Our front desk will confirm your spot shortly. (Members: include your MXB ID to speed things up.)',
    fallback: 'Thanks for your message! I have passed this to our team — a real human will reply shortly.\n\nMeanwhile use the menu below.',
    schedule_footer: '\n\nReply *book <class time>* and we will save your spot!',
    lang_set: 'Language set to English ✅'
  },
  vi: {
    choose: 'Choose your language / Chọn ngôn ngữ:',
    welcome: 'Chào mừng bạn đến với *ModernX Boxing* — phòng tập boxing hiện đại tại Hà Nội!\n\nHỏi mình bất cứ điều gì: giá, lịch tập, tuần tập thử, địa chỉ...\nDùng menu bên dưới bất cứ lúc nào.',
    menu_title: '*Menu chính* — chọn một mục:',
    btn_today: 'Lịch hôm nay', btn_price: 'Bảng giá', btn_trial: 'Tập thử miễn phí', btn_loc: 'Địa chỉ', btn_lang: '🌐 Ngôn ngữ',
    trial: 'Lựa chọn tuyệt vời! *Tuần tập thử miễn phí* bao gồm tất cả các lớp nhóm + mượn găng miễn phí.\n\nBạn hãy trả lời với *tên + số điện thoại* và ngày muốn bắt đầu — đội ngũ sẽ xác nhận trong vài giờ.',
    booking: 'Đã nhận yêu cầu đặt lớp! Lễ tân sẽ xác nhận chỗ của bạn ngay. (Hội viên: gửi kèm mã MXB để xử lý nhanh hơn.)',
    fallback: 'Cảm ơn tin nhắn của bạn! Mình đã chuyển cho đội ngũ — nhân viên sẽ trả lời bạn sớm.\n\nTrong lúc chờ, dùng menu bên dưới. (Nội dung FAQ hiện trả lời bằng tiếng Anh.)',
    schedule_footer: '\n\nTrả lời *book <giờ lớp>* để chúng mình giữ chỗ cho bạn!',
    lang_set: 'Đã chuyển sang Tiếng Việt ✅'
  }
};

const langKb = () => Markup.inlineKeyboard([[
  Markup.button.callback('English 🇬🇧', 'lang_en'),
  Markup.button.callback('Tiếng Việt 🇻🇳', 'lang_vi')
]]);

const menuKb = (id) => {
  const L = T[getLang(id)];
  return Markup.inlineKeyboard([
    [Markup.button.callback(L.btn_today, 'menu_today'), Markup.button.callback(L.btn_price, 'menu_price')],
    [Markup.button.callback(L.btn_trial, 'menu_trial'), Markup.button.callback(L.btn_loc, 'menu_loc')],
    [Markup.button.callback(L.btn_lang, 'menu_lang')]
  ]);
};

// ---------------------------- helpers ----------------------------

const isAdmin = (id) => String(id) === ADMIN_CHAT_ID;
const tsHanoi = () => new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).slice(0, 16);

async function todaySchedule() {
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date().getDay()];
  const d = await getTab('Class Schedule');
  const out = [];
  for (let i = 1; i < d.length; i++) if (d[i][1] === day) out.push(`${d[i][2]} - ${d[i][3]} (${d[i][4]}, ${d[i][6]})`);
  return `*Today (${day}):*\n` + out.join('\n');
}

async function matchFaq(t) {
  const d = await getTab('FAQs');
  let best = null, bestScore = 0;
  for (let i = 1; i < d.length; i++) {
    const kws = String(d[i][0]).split(',');
    let score = 0;
    for (const k of kws) { const kw = k.trim(); if (kw && t.includes(kw)) score++; }
    if (score > bestScore) { bestScore = score; best = d[i][2]; }
  }
  return best;
}

async function notifyLead(intent, user, text) {
  if (!ADMIN_CHAT_ID) return;
  const label = intent === 'trial-lead' ? 'TRIAL LEAD' : 'BOOKING REQUEST';
  await bot.telegram.sendMessage(ADMIN_CHAT_ID, `🔥 New ${label} from ${user}:\n"${text}"\n\nReply to them directly or check CS Tickets.`);
}

async function ticket(chatId, user, query, intent, response, status, escalated) {
  const n = Date.now().toString().slice(-6);
  await logTicket(['TK' + n, tsHanoi(), String(chatId), user, query, intent, String(response).slice(0, 80), status, escalated]);
}

// ---------------------------- admin CRM ----------------------------

async function handleAdmin(ctx, text) {
  const t = text.toLowerCase();
  if (t === '/start' || t === '/help')
    return ctx.replyWithMarkdown('*ModernX CRM*\n/member <name or id>\n/renewals - expiring soon\n/today - todays classes\n/stats - dashboard\n/campaigns - marketing ROI\n/tickets - open CS tickets\n/preview - see the customer bot (EN/VI)');
  if (t === '/preview') return sendChooser(ctx);
  if (t.startsWith('/member')) return ctx.replyWithMarkdown(await cmdMember(text.slice(7).trim()));
  if (t.startsWith('/renewals')) return ctx.replyWithMarkdown(await cmdRenewals());
  if (t.startsWith('/today')) return ctx.replyWithMarkdown(await todaySchedule());
  if (t.startsWith('/stats')) return ctx.replyWithMarkdown(await cmdStats());
  if (t.startsWith('/campaigns')) return ctx.replyWithMarkdown(await cmdCampaigns());
  if (t.startsWith('/tickets')) return ctx.replyWithMarkdown(await cmdTickets());
  return ctx.reply('Unknown command. /help for the list.');
}

async function cmdMember(q) {
  if (!q) return 'Usage: /member Tran Minh  or  /member MXB042';
  const d = await getTab('Members');
  const hits = [];
  for (let i = 1; i < d.length && hits.length < 3; i++) {
    if (`${d[i][0]} ${d[i][1]} ${d[i][3]}`.toLowerCase().includes(q.toLowerCase())) hits.push(d[i]);
  }
  if (!hits.length) return `No member found for "${q}"`;
  return hits.map(m =>
    `*${m[1]}* (${m[0]})\n${m[4]} | ${m[5]}\nExpiry: ${m[7]}` +
    (m[8] !== '' ? ` | Sessions left: ${m[8]}` : '') +
    `\nClass: ${m[9]} | Source: ${m[10]}\nLTV: ${Number(m[11]).toLocaleString()} VND` +
    (m[12] ? `\nNote: ${m[12]}` : '')
  ).join('\n----------\n');
}

async function cmdRenewals() {
  const d = await getTab('Members');
  const out = [];
  for (let i = 1; i < d.length; i++) if (d[i][5] === 'Expiring Soon') out.push(`${d[i][0]} ${d[i][1]} - exp ${d[i][7]} (${d[i][4]})`);
  return out.length ? `*Renewal targets (${out.length}):*\n` + out.join('\n') : 'No memberships expiring soon.';
}

async function cmdStats() {
  const d = await getTab('Dashboard');
  const out = [];
  for (let i = 1; i < d.length; i++) out.push(`${d[i][0]}: *${d[i][1]}*`);
  return '*Dashboard*\n' + out.join('\n');
}

async function cmdCampaigns() {
  const d = await getTab('Marketing Campaigns');
  const out = [];
  for (let i = 1; i < d.length; i++)
    out.push(`*${d[i][1]}* (${d[i][2]}, ${d[i][11]})\nLeads ${d[i][7]} > Trials ${d[i][8]} > Members ${d[i][9]} | CAC ${Number(d[i][10]).toLocaleString()} VND`);
  return out.join('\n\n');
}

async function cmdTickets() {
  const d = await getTab('CS Tickets');
  const out = [];
  for (let i = 1; i < d.length; i++) if (d[i][7] === 'Open') out.push(`${d[i][0]} ${d[i][3]}: "${d[i][4]}" [${d[i][5]}]`);
  return out.length ? `*Open tickets (${out.length}):*\n` + out.join('\n') : 'No open tickets.';
}

// ---------------------------- customer flow ----------------------------

function sendChooser(ctx) {
  const L = T[getLang(ctx.chat.id)];
  return ctx.replyWithMarkdown(L.choose, langKb());
}

async function handleCustomer(ctx, text) {
  const id = ctx.chat.id;
  const user = ctx.from.username ? '@' + ctx.from.username : (ctx.from.first_name || 'unknown');
  const t = text.toLowerCase();
  const L = T[getLang(id)];
  let reply, kb = null, intent = 'faq', status = 'Closed', escalated = 'No';

  if (t === '/start') { intent = 'welcome'; reply = L.choose; kb = langKb(); }
  else if (t === 'menu' || t === '/menu') { intent = 'menu'; reply = L.menu_title; kb = menuKb(id); }
  else if (t === '/language' || t === '/lang' || t === 'language') { intent = 'language'; reply = L.choose; kb = langKb(); }
  else if (t.includes('today') || t.includes('schedule') || t.includes('lich') || t.includes('lịch')) { intent = 'schedule'; reply = (await todaySchedule()) + L.schedule_footer; kb = menuKb(id); }
  else if (t.includes('trial') || t.includes('join') || t.includes('sign up') || t.includes('dang ky') || t.includes('đăng ký') || t.includes('tap thu') || t.includes('tập thử')) { intent = 'trial-lead'; status = 'Open'; reply = L.trial; }
  else if (t.startsWith('book')) { intent = 'booking'; status = 'Open'; reply = L.booking; }
  else {
    reply = await matchFaq(t);
    if (reply) { kb = menuKb(id); }
    else {
      intent = 'unmatched'; status = 'Open'; escalated = 'Yes'; reply = L.fallback; kb = menuKb(id);
      if (ADMIN_CHAT_ID) await bot.telegram.sendMessage(ADMIN_CHAT_ID, `Escalation from ${user}: "${text}"`);
    }
  }
  if (intent === 'trial-lead' || intent === 'booking') await notifyLead(intent, user, text);
  await ticket(id, user, text, intent, reply, status, escalated);
  return ctx.replyWithMarkdown(reply, kb || {});
}

// ---------------------------- routing ----------------------------

bot.on('callback_query', async (ctx) => {
  const id = ctx.chat.id;
  const user = ctx.from.username ? '@' + ctx.from.username : (ctx.from.first_name || 'unknown');
  const d = ctx.callbackQuery.data;
  await ctx.answerCbQuery();
  if (d === 'lang_en' || d === 'lang_vi') {
    setLang(id, d === 'lang_vi' ? 'vi' : 'en');
    const L = T[getLang(id)];
    await ctx.replyWithMarkdown(L.lang_set + '\n\n' + L.welcome, menuKb(id));
    await ticket(id, user, '[button] ' + d, 'language', L.lang_set, 'Closed', 'No');
    return;
  }
  const L = T[getLang(id)];
  if (d === 'menu_lang') return ctx.replyWithMarkdown(L.choose, langKb());
  let reply = null, intent = 'menu', status = 'Closed';
  if (d === 'menu_today') reply = (await todaySchedule()) + L.schedule_footer;
  else if (d === 'menu_price') reply = await matchFaq('price');
  else if (d === 'menu_loc') reply = await matchFaq('location');
  else if (d === 'menu_trial') { reply = L.trial; intent = 'trial-lead'; status = 'Open'; await notifyLead(intent, user, '[menu] free trial button'); }
  if (reply) { await ctx.replyWithMarkdown(reply, menuKb(id)); await ticket(id, user, '[button] ' + d, intent, reply, status, 'No'); }
});

bot.on('text', async (ctx) => {
  const text = ctx.message.text.trim();
  const id = ctx.chat.id;
  const t = text.toLowerCase();
  if (t === '/language' || t === '/lang') return sendChooser(ctx);
  if (isAdmin(id)) return handleAdmin(ctx, text);
  return handleCustomer(ctx, text);
});

// ---------------------------- server / webhook ----------------------------

const app = express();
app.get('/', (_, res) => res.send('ModernX Boxing bot is running.'));
app.use(await bot.createWebhook({ domain: WEBHOOK_URL }));

app.listen(PORT, async () => {
  console.log('ModernX bot listening on', PORT);
  try {
    await bot.telegram.setMyCommands([
      { command: 'start', description: 'Start / Ngon ngu' },
      { command: 'menu', description: 'Main menu / Menu chinh' },
      { command: 'language', description: 'Change language / Doi ngon ngu' }
    ]);
    console.log('Webhook + commands set to', WEBHOOK_URL);
  } catch (e) { console.error('setup error', e); }
});
