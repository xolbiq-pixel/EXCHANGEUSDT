import { useMemo, useState } from 'react'
import { ArrowDownUp, ArrowRight, BadgeCheck, Bell, ChevronDown, CircleHelp, Clock3, Copy, Headphones, Home, LayoutGrid, ShieldCheck, Sparkles, Wallet } from 'lucide-react'

type Tab = 'Обмен' | 'Операции' | 'Партнёры' | 'Профиль'

const navItems: { label: Tab; icon: typeof Home }[] = [
  { label: 'Обмен', icon: Home },
  { label: 'Операции', icon: Clock3 },
  { label: 'Партнёры', icon: LayoutGrid },
  { label: 'Профиль', icon: Wallet },
]

function App() {
  const [tab, setTab] = useState<Tab>('Обмен')
  const [mode, setMode] = useState<'Покупка' | 'Продажа'>('Покупка')
  const [amount, setAmount] = useState('100')
  const rate = mode === 'Покупка' ? 92.4 : 91.8
  const rubles = useMemo(() => {
    const n = Number(amount.replace(',', '.'))
    return Number.isFinite(n) && n > 0 ? (n * rate).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) : '0'
  }, [amount, rate])

  return (
    <main className="app-shell">
      <div className="ambient ambient-one" />
      <div className="ambient ambient-two" />
      <header className="topbar">
        <a className="brand" href="#" onClick={() => setTab('Обмен')}>
          <span className="brand-mark">E</span>
          <span>EXCHANGE<span className="brand-accent">USDT</span></span>
        </a>
        <div className="top-actions">
          <span className="demo-pill"><span /> DEMO MODE</span>
          <button className="icon-button" aria-label="Уведомления"><Bell size={18} /></button>
        </div>
      </header>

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
          <button className="help-button" aria-label="Помощь"><CircleHelp size={18} /></button>
        </div>
        <div className="mode-switch">
          <button className={mode === 'Покупка' ? 'selected' : ''} onClick={() => setMode('Покупка')}>Покупаю USDT</button>
          <button className={mode === 'Продажа' ? 'selected' : ''} onClick={() => setMode('Продажа')}>Продаю USDT</button>
        </div>
        <div className="amount-panel">
          <div className="field-top"><label>{mode === 'Покупка' ? 'Вы отдаёте' : 'Вы отдаёте'}</label><span>Сумма в USDT</span></div>
          <div className="amount-row">
            <input inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value.replace(/[^0-9.,]/g, ''))} aria-label="Сумма USDT" />
            <div className="asset-chip"><span className="tether-icon">₮</span><b>USDT</b><ChevronDown size={15} /></div>
          </div>
          <div className="field-foot"><span>Доступно в демо</span><span className="muted-value">10 000 USDT</span></div>
        </div>
        <div className="swap-control"><span /><div><ArrowDownUp size={16} /></div><span /></div>
        <div className="amount-panel receive-panel">
          <div className="field-top"><label>Вы получаете</label><span>Расчётная сумма</span></div>
          <div className="amount-row"><strong className="result-amount">{rubles}</strong><div className="asset-chip rub-chip"><b>₽ RUB</b><ChevronDown size={15} /></div></div>
          <div className="field-foot"><span>Ориентировочный курс</span><span className="rate-value">1 USDT = {rate.toLocaleString('ru-RU')} ₽</span></div>
        </div>
        <div className="quote-note"><Clock3 size={14} /> Курс демонстрационный и не является офертой</div>
        <button className="primary-button" onClick={() => alert('Это демонстрационный интерфейс. Реальный обмен отключён.')}>Посмотреть демо <ArrowRight size={17} /></button>
        <div className="secure-note"><BadgeCheck size={14} /> Без реальных платежей и переводов</div>
      </section>

      <section className="market-row">
        <div><span className="section-kicker">РЫНОК</span><h3>USDT / RUB</h3><span className="market-sub">Демо-котировка</span></div>
        <div className="market-rate"><b>92,40 ₽</b><span><span className="trend-dot" /> Условный курс</span></div>
        <div className="market-spark"><span /><span /><span /><span /><span /><span /><span /><span /><span /></div>
      </section>

      <section className="bottom-info">
        <div className="info-icon"><Headphones size={18} /></div><div><b>Нужна помощь?</b><span>Команда поддержки на связи</span></div><ArrowRight size={17} />
      </section>

      <footer className="footer-note">EXCHANGEUSDT <span>•</span> DEMO PROTOTYPE <span>•</span> 2026</footer>

      <nav className="bottom-nav">
        {navItems.map(({ label, icon: Icon }) => <button key={label} className={tab === label ? 'active' : ''} onClick={() => setTab(label)}><Icon size={19} /><span>{label}</span></button>)}
      </nav>
      {tab !== 'Обмен' && <div className="toast-panel"><Copy size={15} /> Раздел «{tab}» появится в следующем этапе разработки.</div>}
    </main>
  )
}

export default App
