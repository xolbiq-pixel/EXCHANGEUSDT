import http from 'node:http'
import { createHmac, timingSafeEqual } from 'node:crypto'

const TOKEN = process.env.TELEGRAM_BOT_TOKEN
const APP_URL = process.env.MINI_APP_URL || 'https://exchangeusdt-demo.onrender.com'
const PORT = Number(process.env.PORT || 10000)
const API = TOKEN ? `https://api.telegram.org/bot${TOKEN}` : ''
const ALLOWED_ORIGINS = new Set([new URL(APP_URL).origin, 'https://exchangeusdt-demo.onrender.com'])

if (!TOKEN) {
  console.error('Missing TELEGRAM_BOT_TOKEN environment variable')
  process.exit(1)
}

async function telegram(method, body = {}) {
  const response = await fetch(`${API}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(35000)
  })
  const data = await response.json()
  if (!data.ok) throw new Error(data.description || `Telegram API error: ${method}`)
  return data.result
}

function validateTelegramInitData(initData) {
  if (typeof initData !== 'string' || !initData) throw new Error('Missing Telegram initData')
  const params = new URLSearchParams(initData)
  const receivedHash = params.get('hash')
  if (!receivedHash || !/^[a-f0-9]{64}$/i.test(receivedHash)) throw new Error('Invalid Telegram signature')
  params.delete('hash')
  const dataCheckString = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => key + '=' + value).join('\n')
  const secretKey = createHmac('sha256', 'WebAppData').update(TOKEN).digest()
  const calculatedHash = createHmac('sha256', secretKey).update(dataCheckString).digest()
  const received = Buffer.from(receivedHash, 'hex')
  if (received.length !== calculatedHash.length || !timingSafeEqual(received, calculatedHash)) throw new Error('Invalid Telegram signature')
  const authDate = Number(params.get('auth_date'))
  const now = Math.floor(Date.now() / 1000)
  if (!Number.isFinite(authDate) || authDate > now + 60 || now - authDate > 86400) throw new Error('Telegram session expired')
  const userRaw = params.get('user')
  if (!userRaw) throw new Error('Telegram user is missing')
  const user = JSON.parse(userRaw)
  if (!Number.isSafeInteger(user.id)) throw new Error('Invalid Telegram user')
  return { id: String(user.id), first_name: String(user.first_name || ''), username: user.username || null, photo_url: user.photo_url || null, auth_date: authDate }
}
async function handleUpdate(update) {
  const message = update.message
  if (!message?.text || !message.chat?.id) return
  const text = message.text.trim()
  if (text.startsWith('/start')) {
    await telegram('sendMessage', {
      chat_id: message.chat.id,
      text: 'Добро пожаловать в EX24!\n\nОткрой приложение, чтобы посмотреть интерфейс и тестовый функционал. Сейчас приложение работает в режиме Sandbox: реальные платежи и переводы отключены.',
      reply_markup: {
        inline_keyboard: [[{ text: 'Открыть EX24', web_app: { url: APP_URL } }]]
      }
    })
  }
}

let offset = 0
let stopping = false
async function poll() {
  while (!stopping) {
    try {
      const updates = await telegram('getUpdates', {
        offset,
        timeout: 25,
        allowed_updates: ['message']
      })
      for (const update of updates) {
        offset = update.update_id + 1
        try { await handleUpdate(update) }
        catch (error) { console.error('Update handling failed:', error.message) }
      }
    } catch (error) {
      console.error('Telegram polling error:', error.message)
      await new Promise(resolve => setTimeout(resolve, 3000))
    }
  }
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  }
  if (req.method === 'OPTIONS') {\n    console.log('CORS_PREFLIGHT', origin || 'no-origin', ALLOWED_ORIGINS.has(origin) ? 'allowed' : 'blocked')\n    res.writeHead(204); res.end(); return\n  }
  if (req.method === 'POST' && req.url === '/api/auth') {\n    console.log('AUTH_REQUEST', origin || 'no-origin', ALLOWED_ORIGINS.has(origin) ? 'allowed-origin' : 'unlisted-origin')
    if (origin && !ALLOWED_ORIGINS.has(origin)) { console.warn('AUTH_REJECTED origin_mismatch'); res.writeHead(403, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, code: 'ORIGIN_NOT_ALLOWED' })); return }
    let raw = ''
    try {
      for await (const chunk of req) { raw += chunk; if (raw.length > 20000) throw new Error('Request too large') }
      const body = JSON.parse(raw || '{}')
      if (!body.initData) { console.warn('AUTH_REJECTED missing_init_data'); res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, code: 'MISSING_INIT_DATA' })); return }
      const user = validateTelegramInitData(body.initData)
      console.log('AUTH_OK telegram_user_verified')
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, user }))
    } catch (error) {
      const message = String(error?.message || '')
      const code = message.includes('signature') ? 'INVALID_SIGNATURE' : message.includes('expired') ? 'SESSION_EXPIRED' : message.includes('user') ? 'INVALID_USER_DATA' : 'AUTH_REQUEST_INVALID'
      console.warn('AUTH_REJECTED', code)
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, code }))
    }
    return
  }
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, service: 'ex24-telegram-api' }))
    return
  }
  res.writeHead(404, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ ok: false, error: 'Not found' }))
})

server.listen(PORT, '0.0.0.0', async () => {
  console.log(`EX24 Telegram API listening on ${PORT}`)
  try {
    await telegram('deleteWebhook', { drop_pending_updates: false })
    await telegram('setChatMenuButton', {
      menu_button: { type: 'web_app', text: 'Открыть EX24', web_app: { url: APP_URL } }
    })
    console.log('Telegram Mini App menu button configured')
  } catch (error) {
    console.error('Could not configure Telegram menu button:', error.message)
  }
  void poll()
})

process.on('SIGTERM', () => {
  stopping = true
  server.close(() => process.exit(0))
})
