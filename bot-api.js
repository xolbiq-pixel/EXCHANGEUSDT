import http from 'node:http'

const TOKEN = process.env.TELEGRAM_BOT_TOKEN
const APP_URL = process.env.MINI_APP_URL || 'https://exchangeusdt-demo.onrender.com'
const PORT = Number(process.env.PORT || 10000)
const API = TOKEN ? `https://api.telegram.org/bot${TOKEN}` : ''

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

const server = http.createServer((req, res) => {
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
