import { useEffect, useMemo, useState } from 'react'
import { Activity, ArrowDownUp, ArrowRight, BadgeCheck, Bell, Check, ChevronRight, CircleHelp, Clock3, Copy, Headphones, Home, LogOut, ShieldCheck, Sparkles, TrendingUp, Users, Wallet } from 'lucide-react'

declare global {
  interface Window {
    Telegram?: { WebApp?: { ready: () => void; expand: () => void; setHeaderColor?: (color: string) => void; setBackgroundColor?: (color: string) => void; initDataUnsafe?: { user?: { id?: number; first_name?: string; username?: string } } } }
  }
}

type Tab = 'Обмен' | 'Ордера' | 'Рынок' | 'Рефералы' | 'Профиль'
type Mode = 'Покупка' | 'Продажа'
type AuthUser = { id: string; first_name: string; username?: string | null; role?: string }
type Offer = { id: number; owner_id: string; owner_name: string; side: 'buy' | 'sell'; price: string; min_amount: string; max_amount: string; available_amount: string; payment_methods: string[]; terms: string }
type ServerOrder = { id: number; offer_id: number; buyer_id: string; seller_id: string; amount: string; price: string; status: string; created_at: string }
type ReferralPerson = { first_name: string; username?: string | null; created_at: string }
type AdminUser = { telegram_id: string; first_name: string; username?: string | null; role: string; created_at: string }
const API_URL = 'https://ex24-telegram-api.onrender.com'

const navItems: { label: Tab; icon: typeof Home }[] = [
  { label: 'Обмен', icon: Home }, { label: 'Ордера', icon: Activity }, { label: 'Рынок', icon: TrendingUp }, { label: 'Рефералы', icon: Users }, { label: 'Профиль', icon: Wallet },
]
const money = (n: number, digits = 2) => n.toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: digits })
const dateTime = (n: number) => new Date(n).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

function App() {
  useEffect(() => {
    const tg = window.Telegram?.WebApp
    tg?.ready(); tg?.expand(); tg?.setHeaderColor?.('#090d0b'); tg?.setBackgroundColor?.('#090d0b')
  }, [])

  const [authUser, setAuthUser] = useState<AuthUser | null>(null)
  const [authStatus, setAuthStatus] = useState<'checking' | 'verified' | 'failed'>('checking')
  const [authError, setAuthError] = useState('')
  const [tab, setTab] = useState<Tab>('Обмен')
  const [mode, setMode] = useState<Mode>('Покупка')
  const [amount, setAmount] = useState('100')
  const [notice, setNotice] = useState('')
  const [showFaq, setShowFaq] = useState(false)
  const [clock, setClock] = useState(Date.now())
  const [rate, setRate] = useState(92.4)
  const [rateUpdated, setRateUpdated] = useState(Date.now())
  const [offers, setOffers] = useState<Offer[]>([])
  const [serverOrders, setServerOrders] = useState<ServerOrder[]>([])
  const [referralPeople, setReferralPeople] = useState<ReferralPerson[]>([])
  const [referralCount, setReferralCount] = useState(0)
  const [adminUsers, setAdminUsers] = useState<AdminUser[]>([])
  const [orderFilter, setOrderFilter] = useState('all')
  const [offerSide, setOfferSide] = useState<'buy' | 'sell'>('sell')
  const [offerPrice, setOfferPrice] = useState('92')
  const [offerMin, setOfferMin] = useState('10')
  const [offerMax, setOfferMax] = useState('500')
  const [offerAvailable, setOfferAvailable] = useState('500')
  const [offerTerms, setOfferTerms] = useState('')
  const [marketLoading, setMarketLoading] = useState(false)

  useEffect(() => {
    const initData = (window.Telegram?.WebApp as any)?.initData
    if (!initData) { setAuthError('Telegram не передал initData'); setAuthStatus('failed'); return }
    let active = true
    fetch(API_URL + '/api/auth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ initData }) })
      .then(async response => {
        const result = await response.json()
        if (!response.ok || !result.ok) throw new Error(result.code || 'AUTH_HTTP_' + response.status)
        if (active) { setAuthUser(result.user); setAuthError(''); setAuthStatus('verified') }
      })
      .catch((error) => { if (active) { setAuthError(error instanceof TypeError ? 'Сервер недоступен или CORS' : String(error?.message || 'NETWORK_ERROR')); setAuthStatus('failed') } })
    return () => { active = false }
  }, [])
  const initDataValue = () => (window.Telegram?.WebApp as any)?.initData || ''
  const apiRequest = async (path: string, method = 'GET', body?: unknown) => {
    const response = await fetch(API_URL + path, { method, headers: { 'content-type': 'application/json', 'X-Telegram-Init-Data': initDataValue() }, ...(body ? { body: JSON.stringify(body) } : {}) })
    const result = await response.json()
    if (!response.ok || !result.ok) throw new Error(result.code || 'API_ERROR')
    return result
  }
  useEffect(() => {
    if (authStatus !== 'verified') return
    let alive = true
    setMarketLoading(true)
    Promise.all([apiRequest('/api/offers'), apiRequest('/api/orders'), apiRequest('/api/referrals').catch(()=>null)])
      .then(([offersResult, ordersResult, referralResult]) => { if (alive) { setOffers(offersResult.offers || []); setServerOrders(ordersResult.orders || []); if(referralResult){setReferralCount(referralResult.invited||0);setReferralPeople(referralResult.people||[])} } })
      .catch(error => { if (alive) showNotice('Не удалось загрузить рынок: ' + (error.message || 'ошибка API')) })
      .finally(() => { if (alive) setMarketLoading(false) })
    return () => { alive = false }
  }, [authStatus])
  const userId = authUser?.id || (authStatus === 'checking' ? 'Проверка…' : 'Не подтверждён')
  const firstName = authUser?.first_name || 'Гость'
  const referralCode = authUser?.id ? 'EX24' + authUser.id.slice(-6) : 'EX24DEMO'
  const rubles = useMemo(() => {
    const n = Number(amount.replace(',', '.'))
    return Number.isFinite(n) && n > 0 ? n * (mode === 'Покупка' ? rate : rate - 0.6) : 0
  }, [amount, mode, rate])

  useEffect(() => { const t = window.setInterval(() => setClock(Date.now()), 1000); return () => window.clearInterval(t) }, [])

  // A public indicative quote is informational only; it is not an executable exchange price.
  useEffect(() => {
    let alive = true
    const load = async () => {
      try {
        const response = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=tether&vs_currencies=rub', { cache: 'no-store' })
        if (!response.ok) return
        const data = await response.json() as { tether?: { rub?: number } }
        if (alive && data.tether?.rub && Number.isFinite(data.tether.rub)) { setRate(data.tether.rub); setRateUpdated(Date.now()) }
      } catch { /* retain clearly labelled indicative fallback */ }
    }
    void load()
    const timer = window.setInterval(() => void load(), 60000)
    return () => { alive = false; window.clearInterval(timer) }
  }, [])

  const showNotice = (message: string) => { setNotice(message); window.setTimeout(() => setNotice(''), 2800) }
  const createOrder = () => { setTab('Рынок'); showNotice('Выбери объявление в общем P2P-рынке.') }
  const createServerOrder = async (offer: Offer) => {
    const n = Number(amount.replace(',', '.'))
    if (!Number.isFinite(n) || n <= 0) { showNotice('Укажи корректную сумму USDT'); return }
    try {
      await apiRequest('/api/orders', 'POST', { offer_id: offer.id, amount: n })
      const [o, r] = await Promise.all([apiRequest('/api/offers'), apiRequest('/api/orders')])
      setOffers(o.offers || []); setServerOrders(r.orders || []); setTab('Ордера')
      showNotice('Заявка сохранена на сервере. Оплата выполняется отдельно.')
    } catch (error: any) { showNotice('Ошибка заявки: ' + (error.message || 'API')) }
  }
  const publishOffer = async () => {
    try {
      await apiRequest('/api/offers', 'POST', { side: offerSide, price: offerPrice, min_amount: offerMin, max_amount: offerMax, available_amount: offerAvailable, payment_methods: [], terms: offerTerms })
      const o = await apiRequest('/api/offers'); setOffers(o.offers || []); setOfferTerms('')
      showNotice('Объявление опубликовано в общем рынке')
    } catch (error: any) { showNotice('Не удалось опубликовать: ' + (error.message || 'API')) }
  }
  const copy = async (value: string, label: string) => {
    try { await navigator.clipboard.writeText(value); showNotice(label + ' скопирован') }
    catch { showNotice(value) }
  }

  if (!window.Telegram?.WebApp) return <main className="telegram-only-screen"><div className="telegram-only-card"><div className="brand-mark">EX</div><div className="eyebrow">EX24 · EXCHANGE</div><h1>Только в Telegram</h1><p>Открой приложение через кнопку меню в чате @EXCHANGEUSDTagent.</p><span className="demo-pill"><span /> TELEGRAM MINI APP</span></div></main>

  const renderExchange = () => <>
    <section className="welcome">
      <div><div className="eyebrow"><Sparkles size={13}/> EX24 · DIGITAL EXCHANGE</div><h1>Обмен.<br/><span>Без лишнего.</span></h1><p>Выбери направление, введи сумму<br/>и создай заявку за пару секунд.</p></div>
      <div className="hero-orb" aria-hidden="true"><div className="orb-ring"/><div className="orb-core">EX</div><span className="orb-caption">EXCHANGE 24</span></div>
    </section>
    <div className="status-strip"><div className="status-icon"><ShieldCheck size={17}/></div><div><b>Тестовый контур</b><span>Создание ордеров без движения денег</span></div><span className="status-live">SANDBOX</span></div>
    <section className="exchange-card">
      <div className="card-heading"><div><span className="section-kicker">БЫСТРЫЙ ОБМЕН</span><h2>Обмен USDT / RUB</h2></div><button className="help-button" onClick={()=>setShowFaq(!showFaq)} aria-label="Помощь"><CircleHelp size={18}/></button></div>
      <div className="mode-switch"><button className={mode==='Покупка'?'selected':''} onClick={()=>setMode('Покупка')}>Купить USDT</button><button className={mode==='Продажа'?'selected':''} onClick={()=>setMode('Продажа')}>Продать USDT</button></div>
      <div className="amount-panel"><div className="field-top"><label>Сумма USDT</label><span>Количество</span></div><div className="amount-row"><input inputMode="decimal" value={amount} onChange={e=>setAmount(e.target.value.replace(/[^0-9.,]/g,''))} aria-label="Сумма USDT"/><div className="asset-chip"><span className="tether-icon">₮</span><b>USDT</b></div></div><div className="field-foot"><span>Минимум для расчёта</span><span className="muted-value">1 USDT</span></div></div>
      <div className="swap-control"><span/><div><ArrowDownUp size={16}/></div><span/></div>
      <div className="amount-panel receive-panel"><div className="field-top"><label>{mode==='Покупка'?'Ориентировочно к оплате':'Ориентировочно к получению'}</label><span>Расчёт</span></div><div className="amount-row"><strong className="result-amount">{money(rubles)} ₽</strong><div className="asset-chip rub-chip"><b>RUB</b></div></div><div className="field-foot"><span>Индикативный курс</span><span className="rate-value">1 USDT ≈ {money(mode==='Покупка'?rate:rate-.6)} ₽</span></div></div>
      <div className="quote-note"><Clock3 size={14}/> Котировка обновлена {dateTime(rateUpdated)} · не является ценой сделки</div>
      <button className="primary-button" onClick={createOrder}>Обменять <ArrowRight size={17}/></button>
      <div className="secure-note"><BadgeCheck size={14}/> Sandbox: без платежей и переводов</div>
    </section>
    <section className="market-row"><div><span className="section-kicker">ИНДИКАТИВНЫЙ РЫНОК</span><h3>USDT / RUB</h3><span className="market-sub">Публичная котировка · CoinGecko</span></div><div className="market-rate"><b>{money(rate)} ₽</b><span><span className="trend-dot"/> Обновлено {dateTime(rateUpdated)}</span></div><div className="market-spark"><span/><span/><span/><span/><span/><span/><span/><span/><span/></div></section>
    <div className="quick-stats"><div><span>Мои ордера</span><b>{serverOrders.length}</b></div><div><span>Открытые</span><b>{serverOrders.filter(o=>['created','accepted'].includes(o.status)).length}</b></div><div><span>Время</span><b>{new Date(clock).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'})}</b></div></div>
    {showFaq&&<div className="inline-panel"><b>Как работает приложение?</b><p>Сейчас доступны расчёт, создание и локальная история тестовых ордеров. Реальные сделки, хранение средств и выплаты не подключены.</p></div>}
  </>

  const visibleOrders = orderFilter==='all' ? serverOrders : serverOrders.filter(o=>o.status===orderFilter)
  const renderOrders = () => <section className="page-section"><div className="page-heading"><span className="section-kicker">TRADE HISTORY</span><h1>Мои ордера<span>.</span></h1><p>Заявки, сохранённые на сервере EX24.</p></div><div className="summary-card"><div><span>Всего заявок</span><b>{serverOrders.length}</b></div><div><span>Открытые</span><b className="green-text">{serverOrders.filter(o=>['created','accepted'].includes(o.status)).length}</b></div></div><div className="list-heading"><b>История заявок</b><span>{serverOrders.length} · SERVER</span></div><div className="mode-switch order-filters"><button className={orderFilter==='all'?'selected':''} onClick={()=>setOrderFilter('all')}>Все</button><button className={orderFilter==='created'?'selected':''} onClick={()=>setOrderFilter('created')}>Новые</button><button className={orderFilter==='accepted'?'selected':''} onClick={()=>setOrderFilter('accepted')}>В работе</button><button className={orderFilter==='completed'?'selected':''} onClick={()=>setOrderFilter('completed')}>Готово</button></div><div className="order-list">{visibleOrders.length===0?<div className="empty-state">Пока нет серверных заявок.</div>:visibleOrders.map(o=><article className="order-item" key={o.id}><div className="order-icon"><ArrowDownUp size={17}/></div><div className="order-main"><b>Заявка #EX-{o.id} · {money(Number(o.amount))} USDT</b><span>Объявление #{o.offer_id} · {dateTime(new Date(o.created_at).getTime())}</span><span>{money(Number(o.amount)*Number(o.price))} ₽ · курс {money(Number(o.price))}</span></div><div className="order-side"><b>{o.status==='created'?'Создана':o.status==='accepted'?'В работе':o.status==='completed'?'Завершена':o.status==='cancelled'?'Отменена':'Спор'}</b></div></article>)}</div><div className="disclaimer-card"><ShieldCheck size={18}/><p>Сервер хранит данные заявки. Приложение не принимает оплату, не хранит USDT и не подтверждает переводы.</p></div></section>

  const renderMarket = () => <section className="page-section"><div className="page-heading"><span className="section-kicker">P2P MARKET</span><h1>Рынок<span>.</span></h1><p>Общие объявления пользователей EX24.</p></div><div className="market-feature"><span className="section-kicker">TETHER · USDT/RUB</span><strong>{money(rate)} ₽</strong><span className="rate-caption">Справочная котировка · не цена объявления</span></div>{['operator','admin','superadmin'].includes(authUser?.role || '')&&<div className="inline-panel"><b>Опубликовать объявление</b><p>Доступно операторам и администраторам.</p><div className="mode-switch"><button className={offerSide==='sell'?'selected':''} onClick={()=>setOfferSide('sell')}>Продаю USDT</button><button className={offerSide==='buy'?'selected':''} onClick={()=>setOfferSide('buy')}>Покупаю USDT</button></div><label>Цена за 1 USDT</label><input className="market-input" value={offerPrice} onChange={e=>setOfferPrice(e.target.value)} inputMode="decimal"/><label>Мин. сумма USDT</label><input className="market-input" value={offerMin} onChange={e=>setOfferMin(e.target.value)} inputMode="decimal"/><label>Макс. сумма USDT</label><input className="market-input" value={offerMax} onChange={e=>setOfferMax(e.target.value)} inputMode="decimal"/><label>Общий доступный объём USDT</label><input className="market-input" value={offerAvailable} onChange={e=>setOfferAvailable(e.target.value)} inputMode="decimal"/><label>Условия (необязательно)</label><input className="market-input" value={offerTerms} onChange={e=>setOfferTerms(e.target.value)} placeholder="Условия сделки"/><button className="primary-button" onClick={publishOffer}>Опубликовать объявление <ArrowRight size={16}/></button></div>}<div className="list-heading"><b>Активные объявления</b><span>{offers.length} · SERVER</span></div>{marketLoading?<div className="empty-state">Загружаем объявления…</div>:offers.length===0?<div className="empty-state">Пока нет активных объявлений.</div>:<div className="order-list">{offers.map(o=><article className="order-item" key={o.id}><div className="order-icon"><ArrowDownUp size={17}/></div><div className="order-main"><b>{o.side==='sell'?'Продажа':'Покупка'} USDT · {money(Number(o.price))} ₽</b><span>{o.owner_name || 'Участник'} · объявление #{o.id}</span><span>Лимиты: {money(Number(o.min_amount))}–{money(Number(o.max_amount))} USDT · доступно {money(Number(o.available_amount))}</span>{o.terms&&<span>{o.terms}</span>}</div><div className="order-side"><button className="cancel-order" onClick={()=>createServerOrder(o)}>{o.side==='sell'?'Купить':'Продать'}</button></div></article>)}</div>}<div className="disclaimer-card"><ShieldCheck size={18}/><p>Заявки фиксируются в базе. Оплата и перевод USDT происходят вне приложения и не подтверждаются автоматически.</p></div></section>

  const renderReferrals = () => <section className="page-section"><div className="page-heading"><span className="section-kicker">INVITE PROGRAM</span><h1>Рефералы<span>.</span></h1><p>Твой личный код приглашения и статистика.</p></div><div className="partner-hero"><div className="partner-symbol"><Users size={25}/></div><span className="section-kicker">YOUR INVITE CODE</span><h2>{referralCode}</h2><p>Приглашай друзей через Telegram. Новые регистрации по ссылке учитываются сервером. Денежные бонусы пока не начисляются.</p><button className="secondary-button" onClick={()=>copy('https://t.me/EXCHANGEUSDTagent?start='+referralCode,'Реферальная ссылка')}><Copy size={15}/> Скопировать ссылку</button></div><div className="summary-card partner-stats"><div><span>Приглашённые</span><b>{referralCount}</b></div><div><span>Начислено</span><b>—</b></div></div><div className="list-heading"><b>Твои приглашения</b><span>{referralPeople.length} · SERVER</span></div><div className="order-list">{referralPeople.length===0?<div className="empty-state">Пока никто не зарегистрировался по твоей ссылке. Отправь её друзьям.</div>:referralPeople.map((p,i)=><article className="order-item" key={p.username||p.created_at+i}><div className="order-icon"><Users size={17}/></div><div className="order-main"><b>{p.first_name||'Пользователь Telegram'}</b><span>{p.username?'@'+p.username:'Без username'}</span><span>Регистрация: {new Date(p.created_at).toLocaleDateString('ru-RU')}</span></div><div className="order-side"><b className="green-text">Приглашён</b></div></article>)}</div><div className="inline-panel"><b>Правила реферальной программы</b><p>Сейчас считается факт регистрации по твоей ссылке. Денежные начисления и выплаты не включены, поэтому баланс бонусов не отображается как реальные деньги.</p></div></section>

  const renderProfile = () => <section className="page-section"><div className="page-heading"><span className="section-kicker">ACCOUNT</span><h1>Профиль<span>.</span></h1><p>Аккаунт Telegram и параметры приложения.</p></div><div className="profile-card"><div className="avatar">{firstName.slice(0,1).toUpperCase()}</div><div><b>{firstName}</b><span>ID: {userId}</span>{authStatus === 'failed' && <small className="auth-debug">Причина: {authError}</small>}</div><span className="demo-tag">{authStatus === 'verified' ? 'TELEGRAM OK' : authStatus === 'checking' ? 'ПРОВЕРКА' : 'НЕ ВОШЁЛ'}</span></div><div className="summary-card"><div><span>Создано ордеров</span><b>{serverOrders.length}</b></div><div><span>Часовой пояс</span><b>Europe/Moscow</b></div></div><div className="menu-card"><button onClick={()=>copy('https://t.me/EXCHANGEUSDTagent','Ссылка на поддержку')}><span><Headphones size={18}/> Поддержка</span><ChevronRight size={17}/></button><button onClick={()=>setShowFaq(!showFaq)}><span><CircleHelp size={18}/> Частые вопросы</span><ChevronRight size={17}/></button><button onClick={()=>showNotice('Документы и правила необходимо добавить до запуска')}><span><ShieldCheck size={18}/> Правила и безопасность</span><ChevronRight size={17}/></button><button onClick={()=>showNotice('Уведомления Telegram управляются настройками бота')}><span><Bell size={18}/> Уведомления</span><ChevronRight size={17}/></button></div>{showFaq&&<div className="inline-panel"><b>Это реальные сделки?</b><p>Нет. Это sandbox-прототип. Нет депозитов, вывода, хранения средств или исполнения обменов.</p></div>}{['admin','superadmin'].includes(authUser?.role||'')&&<div className="inline-panel admin-panel"><b>Управление доступом</b><p>Назначай роли сотрудникам. Выдавай доступ только тем, кому доверяешь.</p><button className="secondary-button" onClick={()=>apiRequest('/api/admin/users').then(r=>setAdminUsers(r.users||[])).catch(e=>showNotice('Админка: '+e.message))}>Загрузить пользователей</button>{adminUsers.map(u=><div className="admin-user" key={u.telegram_id}><div><b>{u.first_name||u.telegram_id}</b><span>{u.username?'@'+u.username+' · ':''}{u.telegram_id}</span></div><select value={u.role} disabled={u.role==='superadmin'} onChange={e=>apiRequest('/api/admin/users/'+u.telegram_id+'/role','POST',{role:e.target.value}).then(()=>{setAdminUsers(prev=>prev.map(x=>x.telegram_id===u.telegram_id?{...x,role:e.target.value}:x));showNotice('Роль обновлена')}).catch(err=>showNotice('Ошибка: '+err.message))}><option value="user">Пользователь</option><option value="operator">Оператор</option><option value="admin">Администратор</option></select></div>)}</div>}<div className="disclaimer-card"><LogOut size={18}/><p>Не вводи seed-фразы, пароли, данные банковских карт или другую платёжную информацию.</p></div></section>

  return <main className="app-shell"><div className="ambient ambient-one"/><div className="ambient ambient-two"/><header className="topbar"><button className="brand brand-button" onClick={()=>setTab('Обмен')}><span className="brand-mark">EX</span><span>EX<span className="brand-accent">24</span></span></button><div className="top-actions"><span className="demo-pill"><span/> SANDBOX</span><button className="icon-button" aria-label="Уведомления" onClick={()=>showNotice('Новых уведомлений нет')}><Bell size={18}/></button></div></header>
    {tab==='Обмен'&&renderExchange()}{tab==='Ордера'&&renderOrders()}{tab==='Рынок'&&renderMarket()}{tab==='Рефералы'&&renderReferrals()}{tab==='Профиль'&&renderProfile()}
    <footer className="footer-note">EX24 <span>•</span> TELEGRAM MINI APP <span>•</span> SANDBOX</footer>
    <nav className="bottom-nav" aria-label="Основная навигация">{navItems.map(({label,icon:Icon})=><button key={label} className={tab===label?'active':''} aria-current={tab===label?'page':undefined} onClick={()=>{setTab(label);setShowFaq(false)}}><Icon size={19}/><span>{label}</span></button>)}</nav>
    {notice&&<div className="toast-panel" role="status"><Check size={15}/>{notice}</div>}
  </main>
}
export default App
