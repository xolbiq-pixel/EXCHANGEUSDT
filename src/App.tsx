import { useEffect, useMemo, useState } from 'react'
import { ArrowDownUp, ArrowRight, BadgeCheck, Bell, Check, ChevronRight, CircleHelp, Clock3, Copy, Headphones, Home, LayoutGrid, LogOut, ShieldCheck, Sparkles, Users, Wallet } from 'lucide-react'

declare global {
  interface Window {
    Telegram?: { WebApp?: { ready: () => void; expand: () => void; setHeaderColor?: (color: string) => void; setBackgroundColor?: (color: string) => void } }
  }
}

type Tab = 'Обмен' | 'Операции' | 'Партнёры' | 'Профиль'
type Mode = 'Покупка' | 'Продажа'

const navItems: { label: Tab; icon: typeof Home }[] = [
  { label: 'Обмен', icon: Home },
  { label: 'Операции', icon: Clock3 },
  { label: 'Партнёры', icon: LayoutGrid },
  { label: 'Профиль', icon: Wallet },
]

const demoOrders = [
  { id: 'EX-2048', type: 'Покупка USDT', amount: '250 USDT', date: 'Сегодня, 12:40', status: 'Завершено' },
  { id: 'EX-2031', type: 'Продажа USDT', amount: '120 USDT', date: 'Вчера, 18:15', status: 'Отменено' },
  { id: 'EX-2017', type: 'Покупка USDT', amount: '500 USDT', date: '26 ноября, 15:22', status: 'Завершено' },
]

function App() {
  useEffect(() => {
    const telegram = window.Telegram?.WebApp
    telegram?.ready()
    telegram?.expand()
    telegram?.setHeaderColor?.('#0a100c')
    telegram?.setBackgroundColor?.('#080c0b')
  }, [])

  const [tab, setTab] = useState<Tab>('Обмен')
  const [mode, setMode] = useState<Mode>('Покупка')
  const [amount, setAmount] = useState('100')
  const [notice, setNotice] = useState('')
  const [showFaq, setShowFaq] = useState(false)
  const rate = mode === 'Покупка' ? 92.4 : 91.8
  const rubles = useMemo(() => {
    const n = Number(amount.replace(',', '.'))
    return Number.isFinite(n) && n > 0 ? (n * rate).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) : '0'
  }, [amount, rate])

  if (!window.Telegram?.WebApp) {
    return (
      <main className="telegram-only-screen">
        <div className="telegram-only-card">
          <div className="brand-mark">E</div>
          <div className="eyebrow">EXCHANGEUSDT</div>
          <h1>Только в Telegram</h1>
          <p>Это приложение открывается внутри Telegram. Найдите нашего бота и нажмите «Открыть приложение».</p>
          <span className="demo-pill"><span /> TELEGRAM MINI APP</span>
        </div>
      </main>
    )
  }

  const showNotice = (message: string) => {
    setNotice(message)
    window.setTimeout(() => setNotice(''), 2600)
  }

  const copyDemoLink = async () => {
    try {
      await navigator.clipboard.writeText('https://t.me/EXCHANGEUSDT_demo')
      showNotice('Демо-ссылка скопирована')
    } catch {
      showNotice('Ссылка для демо: t.me/EXCHANGEUSDT_demo')
    }
  }

  const renderExchange = () => (
    <>
      <section className="welcome">
        <div>
          <div className="eyebrow"><Sparkles size={13} /> DIGITAL ASSET EXCHANGE</div>
          <h1>Обмен без<br /><span>лишнего шума.</span></h1>
          <p>Понятный интерфейс. Прозрачные условия.<br className="desktop-break" /> Всё важное — под рукой.</p>
        </div>
        <div className="hero-orb" aria-hidden="true"><div className="orb-ring" /><div className="orb-core">₮</div><span className="orb-caption">TETHER</span></div>
      </section>

      <div className="status-strip">
        <div className="status-icon"><ShieldCheck size={17} /></div>
        <div><b>Демонстрационный режим</b><span>Реальные операции отключены</span></div>
        <span className="status-live">TEST</span>
      </div>

      <section className="exchange-card">
        <div className="card-heading">
          <div><span className="section-kicker">КОНВЕРТЕР</span><h2>Быстрый обмен</h2></div>
          <button className="help-button" aria-label="Помощь" onClick={() => setShowFaq(!showFaq)}><CircleHelp size={18} /></button>
        </div>
        <div className="mode-switch">
          <button className={mode === 'Покупка' ? 'selected' : ''} onClick={() => setMode('Покупка')}>Покупаю USDT</button>
          <button className={mode === 'Продажа' ? 'selected' : ''} onClick={() => setMode('Продажа')}>Продаю USDT</button>
        </div>
        <div className="amount-panel">
          <div className="field-top"><label>Сумма USDT</label><span>Введите количество</span></div>
          <div className="amount-row">
            <input inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value.replace(/[^0-9.,]/g, ''))} aria-label="Сумма USDT" />
            <div className="asset-chip"><span className="tether-icon">₮</span><b>USDT</b></div>
          </div>
          <div className="field-foot"><span>Доступно в демо</span><span className="muted-value">10 000 USDT</span></div>
        </div>
        <div className="swap-control"><span /><div><ArrowDownUp size={16} /></div><span /></div>
        <div className="amount-panel receive-panel">
          <div className="field-top"><label>{mode === 'Покупка' ? 'Вы отдаёте RUB (расчёт)' : 'Вы получаете RUB (расчёт)'}</label><span>Предварительно</span></div>
          <div className="amount-row"><strong className="result-amount">{rubles}</strong><div className="asset-chip rub-chip"><b>₽ RUB</b></div></div>
          <div className="field-foot"><span>Демо-курс</span><span className="rate-value">1 USDT = {rate.toLocaleString('ru-RU')} ₽</span></div>
        </div>
        <div className="quote-note"><Clock3 size={14} /> Курс демонстрационный и не является офертой</div>
        <button className="primary-button" onClick={() => showNotice('Это демо. Создание реальных заявок отключено.')}>Посмотреть демо <ArrowRight size={17} /></button>
        <div className="secure-note"><BadgeCheck size={14} /> Без реальных платежей и переводов</div>
      </section>

      <section className="market-row">
        <div><span className="section-kicker">РЫНОК</span><h3>USDT / RUB</h3><span className="market-sub">Демо-котировка</span></div>
        <div className="market-rate"><b>92,40 ₽</b><span><span className="trend-dot" /> Условный курс</span></div>
        <div className="market-spark"><span /><span /><span /><span /><span /><span /><span /><span /><span /></div>
      </section>
      {showFaq && <div className="inline-panel"><b>Как работает демо?</b><p>Здесь можно посмотреть интерфейс и расчёт условного курса. Реальные обмены, платежи и переводы не подключены.</p></div>}
      <button className="bottom-info clickable-info" onClick={() => setTab('Профиль')}>
        <div className="info-icon"><Headphones size={18} /></div><div><b>Нужна помощь?</b><span>Перейти в поддержку</span></div><ArrowRight size={17} />
      </button>
    </>
  )

  const renderOrders = () => (
    <section className="page-section">
      <div className="page-heading"><span className="section-kicker">ИСТОРИЯ</span><h1>Мои операции<span>.</span></h1><p>История демонстрационных заявок</p></div>
      <div className="summary-card"><div><span>Всего операций</span><b>03</b></div><div><span>В демо завершено</span><b className="green-text">02</b></div></div>
      <div className="list-heading"><b>Последние операции</b><span>DEMO DATA</span></div>
      <div className="order-list">
        {demoOrders.map(order => <article className="order-item" key={order.id}>
          <div className="order-icon"><ArrowDownUp size={17} /></div>
          <div className="order-main"><b>{order.type}</b><span>{order.id} · {order.date}</span></div>
          <div className="order-side"><b>{order.amount}</b><span className={order.status === 'Завершено' ? 'order-done' : 'order-cancel'}>{order.status}</span></div>
        </article>)}
      </div>
      <div className="disclaimer-card"><ShieldCheck size={18} /><p>Все операции на этом экране — тестовые примеры. Они не отражают реальные платежи или движение средств.</p></div>
    </section>
  )

  const renderPartners = () => (
    <section className="page-section">
      <div className="page-heading"><span className="section-kicker">COMMUNITY</span><h1>Партнёрам<span>.</span></h1><p>Инструменты для будущей партнёрской программы</p></div>
      <div className="partner-hero"><div className="partner-symbol"><Users size={25} /></div><span className="section-kicker">EXCHANGEUSDT NETWORK</span><h2>Растём вместе</h2><p>В демо-версии можно ознакомиться с будущим кабинетом партнёра. Подключение выплат и начислений отключено.</p><button className="secondary-button" onClick={copyDemoLink}><Copy size={15} /> Скопировать демо-ссылку</button></div>
      <div className="summary-card partner-stats"><div><span>Приглашено</span><b>0</b></div><div><span>Демо-бонусы</span><b>0 ₽</b></div></div>
      <div className="inline-panel"><b>Что появится в кабинете</b><ul><li>Персональная ссылка и статистика</li><li>Список приглашённых пользователей</li><li>Правила программы и отчёты</li></ul></div>
    </section>
  )

  const renderProfile = () => (
    <section className="page-section">
      <div className="page-heading"><span className="section-kicker">ACCOUNT</span><h1>Профиль<span>.</span></h1><p>Настройки и информация аккаунта</p></div>
      <div className="profile-card"><div className="avatar">D</div><div><b>Демо-пользователь</b><span>ID: DEMO-0001</span></div><span className="demo-tag">DEMO</span></div>
      <div className="menu-card">
        <button onClick={() => showNotice('Раздел поддержки будет подключён отдельно.')}><span><Headphones size={18} /> Поддержка</span><ChevronRight size={17} /></button>
        <button onClick={() => setShowFaq(!showFaq)}><span><CircleHelp size={18} /> Частые вопросы</span><ChevronRight size={17} /></button>
        <button onClick={() => showNotice('Политика и документы появятся до запуска.')}><span><ShieldCheck size={18} /> Правила и безопасность</span><ChevronRight size={17} /></button>
        <button onClick={() => showNotice('Настройки уведомлений пока не подключены.')}><span><Bell size={18} /> Уведомления</span><ChevronRight size={17} /></button>
      </div>
      {showFaq && <div className="inline-panel"><b>Это настоящий обменник?</b><p>Нет. Это демонстрационный интерфейс. Реальные операции не выполняются, а данные на экранах тестовые.</p></div>}
      <div className="disclaimer-card"><LogOut size={18} /><p>Сейчас вы используете публичный прототип. Не вводите личные данные и платёжную информацию.</p></div>
    </section>
  )

  return (
    <main className="app-shell">
      <div className="ambient ambient-one" /><div className="ambient ambient-two" />
      <header className="topbar">
        <button className="brand brand-button" onClick={() => setTab('Обмен')}><span className="brand-mark">E</span><span>EXCHANGE<span className="brand-accent">USDT</span></span></button>
        <div className="top-actions"><span className="demo-pill"><span /> DEMO MODE</span><button className="icon-button" aria-label="Уведомления" onClick={() => showNotice('Уведомлений пока нет')}><Bell size={18} /></button></div>
      </header>

      {tab === 'Обмен' && renderExchange()}
      {tab === 'Операции' && renderOrders()}
      {tab === 'Партнёры' && renderPartners()}
      {tab === 'Профиль' && renderProfile()}

      <footer className="footer-note">EXCHANGEUSDT <span>•</span> DEMO PROTOTYPE <span>•</span> 2026</footer>
      <nav className="bottom-nav" aria-label="Основная навигация">
        {navItems.map(({ label, icon: Icon }) => <button key={label} className={tab === label ? 'active' : ''} aria-current={tab === label ? 'page' : undefined} onClick={() => { setTab(label); setShowFaq(false) }}><Icon size={19} /><span>{label}</span></button>)}
      </nav>
      {notice && <div className="toast-panel" role="status"><Check size={15} /> {notice}</div>}
    </main>
  )
}

export default App
