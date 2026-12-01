import { useEffect, useMemo, useState } from 'react'
import { Activity, ArrowDownUp, ArrowRight, BadgeCheck, Bell, Check, ChevronRight, CircleHelp, Clock3, Copy, Headphones, Home, LogOut, ShieldCheck, Sparkles, TrendingUp, Users, Wallet } from 'lucide-react'

declare global {
  interface Window {
    Telegram?: { WebApp?: { ready: () => void; expand: () => void; setHeaderColor?: (color: string) => void; setBackgroundColor?: (color: string) => void; initDataUnsafe?: { user?: { id?: number; first_name?: string; username?: string } } } }
  }
}

type Tab = 'Обмен' | 'Ордера' | 'Рынок' | 'Рефералы' | 'Профиль'
type AuthUser = { id: string; first_name: string; username?: string | null; role?: string }
type Offer = { id: number; owner_id: string; owner_name: string; side: 'buy' | 'sell'; price: string; min_amount: string; max_amount: string; available_amount: string; payment_methods: string[]; terms: string; status?: string }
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
  const [amount, setAmount] = useState('100')
  const [notice, setNotice] = useState('')
  const [showFaq, setShowFaq] = useState(false)
  const [rate, setRate] = useState<number | null>(null)
  const [rateUpdated, setRateUpdated] = useState(Date.now())
  const [offers, setOffers] = useState<Offer[]>([])
  const [myOffers, setMyOffers] = useState<Offer[]>([])
  const [serverOrders, setServerOrders] = useState<ServerOrder[]>([])
  const [referralPeople, setReferralPeople] = useState<ReferralPerson[]>([])
  const [referralCount, setReferralCount] = useState(0)
  const [adminUsers, setAdminUsers] = useState<AdminUser[]>([])
  const [orderFilter, setOrderFilter] = useState('all')
  const [offerSide, setOfferSide] = useState<'buy' | 'sell'>('sell')
  const [offerPrice, setOfferPrice] = useState('')
  const [offerMin, setOfferMin] = useState('')
  const [offerMax, setOfferMax] = useState('')
  const [offerAvailable, setOfferAvailable] = useState('')
  const [offerTerms, setOfferTerms] = useState('')
  const [marketLoading, setMarketLoading] = useState(false)
  const [supportOpen, setSupportOpen] = useState(false)
  const [supportMessage, setSupportMessage] = useState('')
  const [supportSending, setSupportSending] = useState(false)
  const [authRetry, setAuthRetry] = useState(0)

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
  }, [authRetry])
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
    Promise.all([apiRequest('/api/offers'), apiRequest('/api/orders'), apiRequest('/api/referrals').catch(()=>null), ['operator','admin','superadmin'].includes(authUser?.role||'') ? apiRequest('/api/offers?mine=1').catch(()=>({offers:[]})) : Promise.resolve({offers:[]})])
      .then(([offersResult, ordersResult, referralResult, mineResult]) => { if (alive) { setOffers(offersResult.offers || []); setMyOffers(mineResult.offers || []); setServerOrders(ordersResult.orders || []); if(referralResult){setReferralCount(referralResult.invited||0);setReferralPeople(referralResult.people||[])} } })
      .catch(error => { if (alive) showNotice('Не удалось загрузить рынок: ' + (error.message || 'ошибка API')) })
      .finally(() => { if (alive) setMarketLoading(false) })
    return () => { alive = false }
  }, [authStatus, authUser?.role])
  const userId = authUser?.id || (authStatus === 'checking' ? 'Проверка…' : 'Не подтверждён')
  const firstName = authUser?.first_name || 'Гость'
  const referralCode = authUser?.id ? 'EX24' + authUser.id.slice(-6) : 'EX24DEMO'
  const rubles = useMemo(() => {
    const n = Number(amount.replace(',', '.'))
    return Number.isFinite(n) && n > 0 && rate ? n * rate : 0
  }, [amount, rate])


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
  const createOrder = () => { setTab('Рынок'); showNotice('Выбери предложение с подходящими условиями.') }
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
    const price=Number(offerPrice.replace(',','.')), min=Number(offerMin.replace(',','.')), max=Number(offerMax.replace(',','.')), available=Number(offerAvailable.replace(',','.'))
    if (![price,min,max,available].every(n=>Number.isFinite(n)&&n>0) || max<min || available<min) { showNotice('Проверь цену, лимиты и доступный объём'); return }
    try {
      await apiRequest('/api/offers', 'POST', { side: offerSide, price, min_amount:min, max_amount:max, available_amount:available, payment_methods: [], terms: offerTerms })
      const [o,m] = await Promise.all([apiRequest('/api/offers'),apiRequest('/api/offers?mine=1')])
      setOffers(o.offers || []); setMyOffers(m.offers || [])
      setOfferPrice(''); setOfferMin(''); setOfferMax(''); setOfferAvailable(''); setOfferTerms('')
      showNotice('Объявление опубликовано')
    } catch (error: any) { showNotice('Не удалось опубликовать: ' + (error.message || 'API')) }
  }
  const sendSupport = async () => {
    if (supportMessage.trim().length < 5) { showNotice('Опиши вопрос подробнее'); return }
    setSupportSending(true)
    try { await apiRequest('/api/support', 'POST', { message: supportMessage.trim() }); setSupportMessage(''); setSupportOpen(false); showNotice('Обращение отправлено в поддержку') }
    catch (error: any) { showNotice('Не удалось отправить: ' + (error.message || 'ошибка')) }
    finally { setSupportSending(false) }
  }
  const copy = async (value: string, label: string) => {
    try { await navigator.clipboard.writeText(value); showNotice(label + ' скопирован') }
    catch { showNotice(value) }
  }

  if (!window.Telegram?.WebApp || (authStatus === 'failed' && authError === 'Telegram не передал initData')) return <main className="telegram-only-screen"><div className="telegram-only-card"><div className="brand-mark">EX</div><div className="eyebrow">EX24 · EXCHANGE</div><h1>Открой EX24 в Telegram</h1><p>Для входа нужен защищённый запуск из бота. Вернись в основной бот @EXCHANGEUSDTagent и нажми «Открыть EX24».</p><a className="secondary-button" href="https://t.me/EXCHANGEUSDTagent">Открыть основной бот</a><button className="secondary-button auth-retry" onClick={()=>{setAuthStatus('checking');setAuthError('');setAuthRetry(x=>x+1)}}>Повторить вход</button><span className="demo-pill"><span /> TELEGRAM MINI APP</span></div></main>

  const visibleOrders = orderFilter==='all' ? serverOrders : serverOrders.filter(o=>orderFilter==='open'?['created','accepted'].includes(o.status):['completed','cancelled','disputed'].includes(o.status))
  const renderExchange = () => <>
    <section className="home-head">
      <div><span className="section-kicker">LLOYD EXCHANGE</span><h1>USDT <span>/</span> RUB</h1><p>Покупка и продажа USDT</p></div>
      <div className="home-rate"><small>Рыночный ориентир</small><b>{rate ? money(rate) + ' ₽' : '—'}</b><small>{rate ? 'Обновлено ' + dateTime(rateUpdated) : 'Курс недоступен'}</small></div>
    </section>
    <section className="home-trade-card">
      <div className="home-trade-tabs"><button className={offerSide==='buy'?'selected':''} onClick={()=>setOfferSide('buy')}>Купить USDT</button><button className={offerSide==='sell'?'selected':''} onClick={()=>setOfferSide('sell')}>Продать USDT</button></div>
      <label className="home-field-label">Сумма</label>
      <div className="home-amount"><input inputMode="decimal" value={amount} onChange={e=>setAmount(e.target.value.replace(/[^0-9.,]/g,''))}/><b>USDT</b></div>
      <div className="home-conversion"><span>Примерно в рублях</span><b>{rate ? money(rubles) + ' ₽' : '—'}</b></div>
      <button className="primary-button" onClick={()=>setTab('Рынок')}>Посмотреть предложения <ArrowRight size={17}/></button>
    </section>
    <section className="home-market-head"><div><h2>Предложения</h2><p>Выбери подходящий курс и условия</p></div><button onClick={()=>setTab('Рынок')}>Все предложения <ChevronRight size={16}/></button></section>
    <div className="home-offers-table">
      <div className="home-offer-head"><span>Направление</span><span>Курс</span><span>Лимит</span><span></span></div>
      {offers.slice(0,5).map(o=><button className="home-offer-row" key={o.id} onClick={()=>setTab('Рынок')}><span><b>{o.side==='sell'?'Продажа':'Покупка'}</b><small>{o.owner_name||'Партнёр'}</small></span><strong>{money(Number(o.price))} ₽</strong><span>{money(Number(o.min_amount))}–{money(Number(o.max_amount))}</span><i>›</i></button>)}
      {offers.length===0&&<div className="home-empty">{marketLoading?'Загружаем предложения…':'Пока нет активных предложений'}</div>}
    </div>
    <div className="home-shortcuts"><button onClick={()=>setTab('Ордера')}><Activity size={18}/><span><b>Мои ордера</b><small>{serverOrders.length} заявок</small></span><ChevronRight size={16}/></button><button onClick={()=>setTab('Профиль')}><Headphones size={18}/><span><b>Поддержка</b><small>Связаться с командой</small></span><ChevronRight size={16}/></button></div>
  </>
  const renderOrders = () => <section className="page-section orders-page">
    <div className="orders-title"><div><span className="section-kicker">LLOYD · P2P</span><h1>Ордера</h1></div><span className="orders-total">{serverOrders.length} всего</span></div>
    {['operator','admin','superadmin'].includes(authUser?.role||'')&&<><div className="staff-order-heading"><div><b>Публикация ордера</b><small>Создай предложение для клиентов</small></div><span>СОТРУДНИК</span></div><div className="offer-create-card"><div className="home-trade-tabs"><button className={offerSide==='sell'?'selected':''} onClick={()=>setOfferSide('sell')}>Продаю USDT</button><button className={offerSide==='buy'?'selected':''} onClick={()=>setOfferSide('buy')}>Покупаю USDT</button></div><label>Курс за 1 USDT · RUB</label><input className="market-input" value={offerPrice} onChange={e=>setOfferPrice(e.target.value)} inputMode="decimal" placeholder="Например, 92.50"/><div className="offer-form-grid"><div><label>Минимум USDT</label><input className="market-input" value={offerMin} onChange={e=>setOfferMin(e.target.value)} inputMode="decimal" placeholder="100"/></div><div><label>Максимум USDT</label><input className="market-input" value={offerMax} onChange={e=>setOfferMax(e.target.value)} inputMode="decimal" placeholder="5000"/></div></div><label>Доступный объём USDT</label><input className="market-input" value={offerAvailable} onChange={e=>setOfferAvailable(e.target.value)} inputMode="decimal" placeholder="Общий объём"/><label>Условия сделки</label><textarea className="market-input" rows={3} value={offerTerms} onChange={e=>setOfferTerms(e.target.value)} placeholder="Способ оплаты, сроки и дополнительные условия"/><button className="primary-button" onClick={publishOffer}>Опубликовать ордер <ArrowRight size={16}/></button></div><div className="list-heading"><b>Мои объявления</b><span>{myOffers.length}</span></div><div className="order-list">{myOffers.length===0?<div className="empty-state">У тебя пока нет опубликованных объявлений.</div>:myOffers.map(o=><article className="staff-offer-row" key={o.id}><div><b>{o.side==='sell'?'Продажа':'Покупка'} USDT · {money(Number(o.price))} ₽</b><small>Лимит {money(Number(o.min_amount))}–{money(Number(o.max_amount))} USDT · доступно {money(Number(o.available_amount))}</small><small>Статус: {o.status==='active'?'Активно':o.status==='paused'?'Пауза':'Закрыто'}</small></div><select value={o.status} onChange={e=>apiRequest('/api/offers/'+o.id+'/status','POST',{status:e.target.value}).then(async()=>{const [m,f]=await Promise.all([apiRequest('/api/offers?mine=1'),apiRequest('/api/offers')]);setMyOffers(m.offers||[]);setOffers(f.offers||[]);showNotice('Статус объявления обновлён')}).catch(err=>showNotice('Не удалось изменить объявление: '+err.message))}><option value="active">Активно</option><option value="paused">Пауза</option><option value="closed">Закрыть</option></select></article>)}</div></>}
    <div className="orders-tabs"><button className={orderFilter==='all'?'active':''} onClick={()=>setOrderFilter('all')}>Все</button><button className={orderFilter==='open'?'active':''} onClick={()=>setOrderFilter('open')}>Активные</button><button className={orderFilter==='history'?'active':''} onClick={()=>setOrderFilter('history')}>История</button></div>
    <div className="orders-columns"><span>Ордер / дата</span><span>Сумма</span><span>Статус</span></div>
    <div className="order-list bybit-order-list">{visibleOrders.length===0?<div className="empty-state">Здесь появятся твои заявки после создания</div>:visibleOrders.map(o=><article className="bybit-order" key={o.id}>
      <div className="bybit-order-top"><b>USDT / RUB <small>#{o.id}</small></b><span className={'order-state state-'+o.status}>{o.status==='created'?'Новый':o.status==='accepted'?'В работе':o.status==='completed'?'Исполнен':o.status==='cancelled'?'Отменён':'Спор'}</span></div>
      <div className="bybit-order-grid"><div><small>Создан</small><b>{dateTime(new Date(o.created_at).getTime())}</b></div><div><small>Количество</small><b>{money(Number(o.amount))} USDT</b></div><div><small>Курс</small><b>{money(Number(o.price))} ₽</b></div><div><small>Сумма</small><b>{money(Number(o.amount)*Number(o.price))} ₽</b></div></div>
      <div className="bybit-order-bottom"><span>Объявление #{o.offer_id}</span>{['operator','admin','superadmin'].includes(authUser?.role||'')&&<select className="order-status-select" value={o.status} onChange={e=>apiRequest('/api/orders/'+o.id+'/status','POST',{status:e.target.value}).then(()=>setServerOrders(prev=>prev.map(x=>x.id===o.id?{...x,status:e.target.value}:x))).catch(err=>showNotice('Статус не обновлён: '+err.message))}><option value="created">Новый</option><option value="accepted">В работе</option><option value="completed">Исполнен</option><option value="cancelled">Отменён</option><option value="disputed">Спор</option></select>}</div>
    </article>)}</div>
  </section>

  const renderMarket = () => <section className="page-section"><div className="page-heading"><span className="section-kicker">P2P MARKET</span><h1>Рынок<span>.</span></h1><p>Общие объявления пользователей EX24.</p></div><div className="market-feature"><span className="section-kicker">TETHER · USDT/RUB</span><strong>{rate ? money(rate) + ' ₽' : '—'}</strong><span className="rate-caption">Справочная котировка · не цена объявления</span></div><div className="list-heading"><b>Активные объявления</b><span>{offers.length} · SERVER</span></div>{marketLoading?<div className="empty-state">Загружаем объявления…</div>:offers.length===0?<div className="empty-state">Пока нет активных объявлений.</div>:<div className="order-list">{offers.map(o=><article className="order-item" key={o.id}><div className="order-icon"><ArrowDownUp size={17}/></div><div className="order-main"><b>{o.side==='sell'?'Продажа':'Покупка'} USDT · {money(Number(o.price))} ₽</b><span>{o.owner_name || 'Участник'} · объявление #{o.id}</span><span>Лимиты: {money(Number(o.min_amount))}–{money(Number(o.max_amount))} USDT · доступно {money(Number(o.available_amount))}</span>{o.terms&&<span>{o.terms}</span>}</div><div className="order-side"><button className="cancel-order" onClick={()=>createServerOrder(o)}>{o.side==='sell'?'Купить':'Продать'}</button></div></article>)}</div>}<div className="disclaimer-card"><ShieldCheck size={18}/><p>Заявки фиксируются в базе. Оплата и перевод USDT происходят вне приложения и не подтверждаются автоматически.</p></div></section>

  const renderReferrals = () => <section className="page-section"><div className="page-heading"><span className="section-kicker">INVITE PROGRAM</span><h1>Рефералы<span>.</span></h1><p>Твой личный код приглашения и статистика.</p></div><div className="partner-hero"><div className="partner-symbol"><Users size={25}/></div><span className="section-kicker">YOUR INVITE CODE</span><h2>{referralCode}</h2><p>Приглашай друзей через Telegram. Новые регистрации по ссылке учитываются сервером. Денежные бонусы пока не начисляются.</p><button className="secondary-button" onClick={()=>copy('https://t.me/EXCHANGEUSDTagent?start='+referralCode,'Реферальная ссылка')}><Copy size={15}/> Скопировать ссылку</button></div><div className="summary-card partner-stats"><div><span>Приглашённые</span><b>{referralCount}</b></div><div><span>Начислено</span><b>—</b></div></div><div className="list-heading"><b>Твои приглашения</b><span>{referralPeople.length} · SERVER</span></div><div className="order-list">{referralPeople.length===0?<div className="empty-state">Пока никто не зарегистрировался по твоей ссылке. Отправь её друзьям.</div>:referralPeople.map((p,i)=><article className="order-item" key={p.username||p.created_at+i}><div className="order-icon"><Users size={17}/></div><div className="order-main"><b>{p.first_name||'Пользователь Telegram'}</b><span>{p.username?'@'+p.username:'Без username'}</span><span>Регистрация: {new Date(p.created_at).toLocaleDateString('ru-RU')}</span></div><div className="order-side"><b className="green-text">Приглашён</b></div></article>)}</div><div className="inline-panel"><b>Правила реферальной программы</b><p>Сейчас считается факт регистрации по твоей ссылке. Денежные начисления и выплаты не включены, поэтому баланс бонусов не отображается как реальные деньги.</p></div></section>

  const renderProfile = () => <section className="page-section"><div className="page-heading"><span className="section-kicker">ACCOUNT</span><h1>Профиль<span>.</span></h1><p>Аккаунт Telegram и параметры приложения.</p></div><div className="profile-card"><div className="avatar">{firstName.slice(0,1).toUpperCase()}</div><div><b>{firstName}</b><span>ID: {userId}</span>{authStatus === 'failed' && <small className="auth-debug">Причина: {authError}</small>}</div><span className="demo-tag">{authStatus === 'verified' ? 'TELEGRAM OK' : authStatus === 'checking' ? 'ПРОВЕРКА' : 'НЕ ВОШЁЛ'}</span></div><div className="summary-card"><div><span>Создано ордеров</span><b>{serverOrders.length}</b></div><div><span>Часовой пояс</span><b>Europe/Moscow</b></div></div><div className="menu-card"><button onClick={()=>setSupportOpen(!supportOpen)}><span><Headphones size={18}/> Написать в поддержку</span><ChevronRight size={17}/></button><button onClick={()=>setShowFaq(!showFaq)}><span><CircleHelp size={18}/> Частые вопросы</span><ChevronRight size={17}/></button><button onClick={()=>showNotice('Правила сделки согласуются с оператором до оплаты')}><span><ShieldCheck size={18}/> Правила и безопасность</span><ChevronRight size={17}/></button><button onClick={()=>showNotice('Уведомления Telegram управляются настройками бота')}><span><Bell size={18}/> Уведомления</span><ChevronRight size={17}/></button></div><div className="list-heading"><b>Связь и наши площадки</b><span>OFFICIAL</span></div><div className="menu-card"><a href="https://t.me/ll0yd" target="_blank" rel="noreferrer"><span><Headphones size={18}/> Личная связь · @ll0yd</span><ChevronRight size={17}/></a><a href="https://t.me/lloyd_ob" target="_blank" rel="noreferrer"><span><ArrowDownUp size={18}/> Обменник · @lloyd_ob</span><ChevronRight size={17}/></a><a href="https://t.me/lloyd_ob2" target="_blank" rel="noreferrer"><span><ArrowDownUp size={18}/> Обменник · @lloyd_ob2</span><ChevronRight size={17}/></a><a href="https://t.me/lloyd_p2p" target="_blank" rel="noreferrer"><span><Users size={18}/> P2P-канал · @lloyd_p2p</span><ChevronRight size={17}/></a><a href="https://t.me/ll0yd_agent" target="_blank" rel="noreferrer"><span><Bell size={18}/> Бот · @ll0yd_agent</span><ChevronRight size={17}/></a></div>{showFaq&&<div className="inline-panel"><b>Как проходит обмен?</b><p>Выбери объявление, создай заявку и дождись ответа оператора. Реквизиты и порядок расчёта согласуются по конкретной заявке.</p></div>}{supportOpen&&<div className="inline-panel support-panel"><b>Обращение в поддержку</b><p>Опиши вопрос. Сообщение поступит ответственному сотруднику в Telegram.</p><textarea className="market-input" rows={4} value={supportMessage} onChange={e=>setSupportMessage(e.target.value)} placeholder="Текст обращения"/><button className="primary-button" disabled={supportSending} onClick={sendSupport}>{supportSending?'Отправляем…':'Отправить обращение'}</button></div>}{['admin','superadmin'].includes(authUser?.role||'')&&<div className="inline-panel admin-panel"><b>Управление доступом</b><p>Назначай роли сотрудникам. Выдавай доступ только тем, кому доверяешь.</p><div className="admin-howto">Чтобы выдать права через Telegram: напиши боту /id, получи свой числовой ID. Владелец после настройки доступа сможет выдать сотруднику роль командой /grantadmin TELEGRAM_ID.</div><button className="secondary-button" onClick={()=>apiRequest('/api/admin/users').then(r=>setAdminUsers(r.users||[])).catch(e=>showNotice('Админка: '+e.message))}>Загрузить пользователей</button>{adminUsers.map(u=><div className="admin-user" key={u.telegram_id}><div><b>{u.first_name||u.telegram_id}</b><span>{u.username?'@'+u.username+' · ':''}{u.telegram_id}</span></div><select value={u.role} disabled={u.role==='superadmin'} onChange={e=>apiRequest('/api/admin/users/'+u.telegram_id+'/role','POST',{role:e.target.value}).then(()=>{setAdminUsers(prev=>prev.map(x=>x.telegram_id===u.telegram_id?{...x,role:e.target.value}:x));showNotice('Роль обновлена')}).catch(err=>showNotice('Ошибка: '+err.message))}><option value="user">Пользователь</option><option value="operator">Оператор</option><option value="admin">Администратор</option></select></div>)}</div>}<div className="disclaimer-card"><LogOut size={18}/><p>Не вводи seed-фразы, пароли, данные банковских карт или другую платёжную информацию.</p></div></section>

  return <main className="app-shell"><div className="ambient ambient-one"/><div className="ambient ambient-two"/><header className="topbar"><button className="brand brand-button" onClick={()=>setTab('Обмен')}><span className="brand-mark">EX</span><span>LLOYD<span className="brand-accent"> EXCHANGE</span></span></button><div className="top-actions"><span className="demo-pill"><span/> EX24</span><button className="icon-button" aria-label="Уведомления" onClick={()=>showNotice('Новых уведомлений нет')}><Bell size={18}/></button></div></header>
    {tab==='Обмен'&&renderExchange()}{tab==='Ордера'&&renderOrders()}{tab==='Рынок'&&renderMarket()}{tab==='Рефералы'&&renderReferrals()}{tab==='Профиль'&&renderProfile()}
    <footer className="footer-note">EX24 <span>•</span> USDT / RUB</footer>
    <nav className="bottom-nav" aria-label="Основная навигация">{navItems.map(({label,icon:Icon})=><button key={label} className={tab===label?'active':''} aria-current={tab===label?'page':undefined} onClick={()=>{setTab(label);setShowFaq(false)}}><Icon size={19}/><span>{label}</span></button>)}</nav>
    {notice&&<div className="toast-panel" role="status"><Check size={15}/>{notice}</div>}
  </main>
}
export default App
