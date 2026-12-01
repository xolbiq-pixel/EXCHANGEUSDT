import { useEffect, useState } from 'react'
import { Activity, ArrowDownUp, ArrowRight, Bell, Check, ChevronRight, CircleHelp, Copy, Headphones, Home, LogOut, ShieldCheck, TrendingUp, Users, Wallet } from 'lucide-react'

declare global {
  interface Window {
    Telegram?: { WebApp?: { ready: () => void; expand: () => void; setHeaderColor?: (color: string) => void; setBackgroundColor?: (color: string) => void; initDataUnsafe?: { user?: { id?: number; first_name?: string; username?: string } } } }
  }
}

type Tab = 'Обмен' | 'Ордера' | 'Объявления' | 'Рефералы' | 'Профиль'
type AuthUser = { id: string; first_name: string; username?: string | null; role?: string }
type Offer = { id: number; owner_id: string; owner_name: string; side: 'buy' | 'sell'; price: string; min_amount: string; max_amount: string; available_amount: string; payment_methods: string[]; terms: string; status?: string; verified_maker?: boolean }
type ServerOrder = { id: number; offer_id: number; buyer_id: string; seller_id: string; amount: string; price: string; status: string; created_at: string; counterparty_name?: string; rated_by_me?: boolean; buyer_name?: string; seller_name?: string }
type ReferralPerson = { first_name: string; username?: string | null; created_at: string; published_offer?: boolean; turnover_rub?: string | number; is_active?: boolean }
type SupportConversation = {telegram_id:string;first_name:string;username?:string|null;last_message:string;last_direction:'in'|'out';last_at:string;message_count:number}
type SupportMessage = {id:number;direction:'in'|'out';message:string;created_at:string}
type AdminUser = { telegram_id: string; first_name: string; username?: string | null; role: string; level_override?: string | null; created_at: string; turnover_rub: string; completed_orders: number; referrals: number; rating_average: string; rating_count: number }
const API_URL = 'https://ex24-telegram-api.onrender.com'

const navItems: { label: Tab; icon: typeof Home }[] = [
  { label: 'Обмен', icon: Home }, { label: 'Ордера', icon: Activity }, { label: 'Объявления', icon: ArrowDownUp }, { label: 'Рефералы', icon: Users }, { label: 'Профиль', icon: Wallet },
]
const money = (n: number, digits = 2) => n.toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: digits })
const dateTime = (n: number) => new Date(n).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

function App() {
  useEffect(() => {
    const tg = window.Telegram?.WebApp
    tg?.ready(); tg?.expand(); tg?.setHeaderColor?.('#0B0B10'); tg?.setBackgroundColor?.('#0B0B10')
  }, [])

  const [authUser, setAuthUser] = useState<AuthUser | null>(null)
  const [authStatus, setAuthStatus] = useState<'checking' | 'verified' | 'failed'>('checking')
  const [authError, setAuthError] = useState('')
  const [tab, setTab] = useState<Tab>('Обмен')
  const [notice, setNotice] = useState('')
  const [showFaq, setShowFaq] = useState(false)
  const [profileStats, setProfileStats] = useState({turnover_rub:0,completed_orders:0,referrals:0,level:'Новичок',rating_average:0,rating_count:0})
  const [marketSide, setMarketSide] = useState<'all'|'buy'|'sell'>('all')
  const [marketSearch, setMarketSearch] = useState('')
  const [offers, setOffers] = useState<Offer[]>([])
  const [myOffers, setMyOffers] = useState<Offer[]>([])
  const [serverOrders, setServerOrders] = useState<ServerOrder[]>([])
  const [referralPeople, setReferralPeople] = useState<ReferralPerson[]>([])
  const [referralCount, setReferralCount] = useState(0)
  const [referralStats, setReferralStats] = useState({published:0,active:0,referred_turnover_rub:0,verified_maker:false,goal:25})
  const [adminUsers, setAdminUsers] = useState<AdminUser[]>([])
  const [adminOrders, setAdminOrders] = useState<ServerOrder[]>([])
  const [supportSearch,setSupportSearch] = useState('')
  const [supportInbox,setSupportInbox] = useState<SupportConversation[]>([])
  const [supportThread,setSupportThread] = useState<SupportMessage[]>([])
  const [supportTarget,setSupportTarget] = useState<{telegram_id:string;first_name:string;username?:string|null}|null>(null)
  const [supportReply,setSupportReply] = useState('')
  const [supportAdminLoading,setSupportAdminLoading] = useState(false)
  const [walletBalance,setWalletBalance] = useState('0')
  const [walletTransactions,setWalletTransactions] = useState<any[]>([])
  const [walletBusy,setWalletBusy] = useState(false)
  const [shastaStatus,setShastaStatus] = useState<{online:boolean;block?:number}|null>(null)
  const [ratingDrafts, setRatingDrafts] = useState<Record<number,{score:number;comment:string}>>({})
  const [orderFilter, setOrderFilter] = useState('all')
  const [offerSide, setOfferSide] = useState<'buy' | 'sell'>('buy')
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
    let response: Response
    try { response = await fetch(API_URL + path, { method, headers: { 'content-type': 'application/json', 'X-Telegram-Init-Data': initDataValue() }, ...(body ? { body: JSON.stringify(body) } : {}) }) }
    catch { throw new Error('Нет связи с сервером API') }
    const result = await response.json().catch(() => ({} as any))
    if (!response.ok || !result.ok) throw new Error((result.code || result.error || 'HTTP_'+response.status))
    return result
  }
  const loadWallet = async () => {
    try { const r=await apiRequest('/api/wallet'); setWalletBalance(String(r.balance||'0')); setWalletTransactions(r.transactions||[]) }
    catch(e:any) { showNotice('Кошелёк: '+(e.message||'ошибка загрузки')) }
  }
  useEffect(() => { if(authStatus==='verified') void loadWallet() }, [authStatus])
  useEffect(() => {
    let alive = true
    fetch(API_URL + '/api/network/shasta').then(async response => {
      const result = await response.json()
      if (alive) setShastaStatus({online:!!response.ok && !!result.ok,block:result.block_number})
    }).catch(() => { if (alive) setShastaStatus({online:false}) })
    return () => { alive = false }
  }, [])
  const testCredit = async () => {
    const raw=window.prompt('Сколько TEST USDT добавить? Максимум 1000 за операцию. Это учебные токены, не реальные USDT.','100')
    if(raw===null)return
    const amount=Number(raw.replace(',','.'))
    if(!Number.isFinite(amount)||amount<=0){showNotice('Укажи корректную сумму');return}
    setWalletBusy(true)
    try { const r=await apiRequest('/api/wallet/test-credit','POST',{amount}); setWalletBalance(String(r.balance)); await loadWallet(); showNotice('Тестовый баланс пополнен') }
    catch(e:any){showNotice('Пополнение: '+(e.message||'ошибка'))}
    finally{setWalletBusy(false)}
  }
  const testWithdraw = async () => {
    const raw=window.prompt('Сколько TEST USDT списать?','10')
    if(raw===null)return
    const amount=Number(raw.replace(',','.'))
    if(!Number.isFinite(amount)||amount<=0){showNotice('Укажи корректную сумму');return}
    const destination=window.prompt('Укажи тестовую метку получателя (не реальный адрес перевода):','TEST-RECIPIENT')
    if(!destination)return
    setWalletBusy(true)
    try { const r=await apiRequest('/api/wallet/test-withdraw','POST',{amount,destination}); setWalletBalance(String(r.balance)); await loadWallet(); showNotice('Тестовое списание выполнено. В блокчейн ничего не отправлено.') }
    catch(e:any){showNotice('Вывод: '+(e.message||'ошибка'))}
    finally{setWalletBusy(false)}
  }

  useEffect(() => {
    if (authStatus !== 'verified') return
    let alive = true
    setMarketLoading(true)
    Promise.all([apiRequest('/api/offers'), apiRequest('/api/orders'), apiRequest('/api/referrals').catch(()=>null), apiRequest('/api/offers?mine=1').catch(()=>({offers:[]})), apiRequest('/api/profile/stats').catch(()=>null)])
      .then(([offersResult, ordersResult, referralResult, mineResult, statsResult]) => { if (alive) { setOffers(offersResult.offers || []); setMyOffers(mineResult.offers || []); setServerOrders(ordersResult.orders || []); if(referralResult){setReferralCount(referralResult.invited||0);setReferralPeople(referralResult.people||[]);setReferralStats({published:referralResult.published||0,active:referralResult.active||0,referred_turnover_rub:Number(referralResult.referred_turnover_rub||0),verified_maker:!!referralResult.verified_maker,goal:referralResult.goal||25})} if(statsResult)setProfileStats(statsResult) } })
      .catch(error => { if (alive) showNotice('Не удалось загрузить рынок: ' + (error.message || 'ошибка API')) })
      .finally(() => { if (alive) setMarketLoading(false) })
    return () => { alive = false }
  }, [authStatus, authUser?.role])
  const userId = authUser?.id || (authStatus === 'checking' ? 'Проверка…' : 'Не подтверждён')
  const firstName = authUser?.first_name || 'Гость'
  const referralCode = authUser?.id ? 'ZVX' + authUser.id.slice(-6) : 'ZVXDEMO'





  const showNotice = (message: string) => { setNotice(message); window.setTimeout(() => setNotice(''), 2800) }
  const createServerOrder = async (offer: Offer) => {
    const entered = window.prompt('Сколько USDT? Лимит объявления: '+money(Number(offer.min_amount))+'–'+money(Number(offer.max_amount)), String(Math.max(Number(offer.min_amount),1)))
    if (entered === null) return
    const n = Number(entered.replace(',', '.'))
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
  const deleteOffer = async (offer: Offer) => {
    if (!window.confirm('Удалить объявление №'+offer.id+'? Оно исчезнет с рынка.')) return
    try {
      await apiRequest('/api/offers/'+offer.id,'DELETE')
      const [m,f] = await Promise.all([apiRequest('/api/offers?mine=1'),apiRequest('/api/offers')])
      setMyOffers(m.offers||[]); setOffers(f.offers||[])
      showNotice('Объявление удалено с рынка')
    } catch (error:any) { showNotice('Не удалось удалить: '+(error.message||'ошибка API')) }
  }
  const sendSupport = async () => {
    if (supportMessage.trim().length < 5) { showNotice('Опиши вопрос подробнее'); return }
    setSupportSending(true)
    try { await apiRequest('/api/support', 'POST', { message: supportMessage.trim() }); setSupportMessage(''); setSupportOpen(false); showNotice('Обращение отправлено в поддержку') }
    catch (error: any) { showNotice('Не удалось отправить: ' + (error.message || 'ошибка')) }
    finally { setSupportSending(false) }
  }
  const loadSupportInbox = async (search = supportSearch) => {
    setSupportAdminLoading(true)
    try { const r=await apiRequest('/api/admin/support?search='+encodeURIComponent(search)); setSupportInbox(r.conversations||[]) }
    catch(e:any){showNotice('Поддержка: '+(e.message||'ошибка'))}
    finally{setSupportAdminLoading(false)}
  }
  const openSupportThread = async (u:SupportConversation|{telegram_id:string;first_name:string;username?:string|null}) => {
    try { const r=await apiRequest('/api/admin/support?user_id='+encodeURIComponent(u.telegram_id)); setSupportTarget(r.user); setSupportThread(r.messages||[]); setSupportReply('') }
    catch(e:any){showNotice('Не удалось открыть диалог: '+e.message)}
  }
  const sendSupportReply = async () => {
    if(!supportTarget || !supportReply.trim()) return
    try { await apiRequest('/api/admin/support/reply','POST',{target:supportTarget.telegram_id,message:supportReply.trim()}); setSupportReply(''); await openSupportThread(supportTarget); await loadSupportInbox(); showNotice('Ответ отправлен в Telegram') }
    catch(e:any){showNotice('Не удалось отправить ответ: '+e.message)}
  }
  const copy = async (value: string, label: string) => {
    try { await navigator.clipboard.writeText(value); showNotice(label + ' скопирован') }
    catch { showNotice(value) }
  }

  if (!window.Telegram?.WebApp || (authStatus === 'failed' && authError === 'Telegram не передал initData')) return <main className="telegram-only-screen"><div className="telegram-only-card"><div className="brand-mark">Z</div><div className="eyebrow">ZENVEX · DIGITAL ASSETS</div><h1>Открой ZENVEX в Telegram</h1><p>Для входа нужен защищённый запуск из бота. Вернись в основной бот @EXCHANGEUSDTagent и нажми «Открыть ZENVEX».</p><a className="secondary-button" href="https://t.me/EXCHANGEUSDTagent">Открыть основной бот</a><button className="secondary-button auth-retry" onClick={()=>{setAuthStatus('checking');setAuthError('');setAuthRetry(x=>x+1)}}>Повторить вход</button><span className="demo-pill"><span /> TELEGRAM MINI APP</span></div></main>

  const visibleOrders = orderFilter==='all' ? serverOrders : serverOrders.filter(o=>orderFilter==='open'?['created','accepted'].includes(o.status):['completed','cancelled','disputed'].includes(o.status))
  const renderExchange = () => <section className="page-section new-home">
    <div className="exchange-hero"><div className="home-brandline"><span className="section-kicker">ZENVEX · DIGITAL ASSETS</span><span className="online-indicator"><i/> P2P MARKET</span></div><div className="hero-copy"><h1>Обменивай.<br/><span>Свободно.</span></h1><p>Покупай и продавай USDT напрямую у участников рынка.</p></div><div className="hero-coin">₮<span>USDT</span></div><div className="hero-bottom"><span><i/> Сделки между пользователями</span><span>RUB / USDT</span></div></div>
    <div className="home-title"><span className="section-kicker">БЫСТРЫЙ ДОСТУП</span><h2>Начни обмен</h2><p>Выбери направление — рынок покажет доступные объявления.</p></div>
    <div className="home-actions-grid">
      <button className="home-action buy-action" onClick={()=>{setMarketSide('sell');setTab('Объявления')}}><span>01 / BUY</span><b>Купить USDT <ArrowRight size={18}/></b><small>Выбрать продавца · RUB → USDT</small></button>
      <button className="home-action sell-action" onClick={()=>{setMarketSide('buy');setTab('Объявления')}}><span>02 / SELL</span><b>Продать USDT <ArrowRight size={18}/></b><small>Выбрать покупателя · USDT → RUB</small></button>
    </div>
    <div className="wallet-home-card"><div className="wallet-home-head"><span className="section-kicker">ZENVEX WALLET</span><span className="wallet-status">TRON · TEST MODE</span></div><div className="wallet-balance"><small>Тестовый баланс</small><b>{money(Number(walletBalance),6)} TEST USDT</b><span>Учебный баланс · не имеет денежной стоимости</span></div><div className="wallet-actions"><button disabled={walletBusy} onClick={testCredit}><ArrowDownUp size={18}/><span><b>Тестовое пополнение</b><small>Начислить учебные токены</small></span><ChevronRight size={16}/></button><button disabled={walletBusy} onClick={testWithdraw}><Wallet size={18}/><span><b>Тестовый вывод</b><small>Списать токены из симулятора</small></span><ChevronRight size={16}/></button></div><p>Сеть TRON Shasta: {shastaStatus===null?'проверяем…':shastaStatus.online?'подключена · блок #'+shastaStatus.block:'нет ответа'}. Только чтение сети. Это пока симулятор: адресов, on-chain депозитов и переводов нет.</p>{walletTransactions.length>0&&<div className="wallet-test-history"><b>Последние операции</b>{walletTransactions.slice(0,5).map((tx:any)=><div key={tx.id}><span>{tx.kind==='test_credit'?'Тестовое пополнение':'Тестовый вывод'}<small>{dateTime(new Date(tx.created_at).getTime())}</small></span><strong>{tx.kind==='test_credit'?'+':'−'}{money(Number(tx.amount),6)} TEST USDT</strong></div>)}</div>}</div>
    <div className="home-summary-row"><div><small>Мои сделки</small><b>{serverOrders.length}</b><button onClick={()=>setTab('Ордера')}>Открыть ордера <ChevronRight size={14}/></button></div><div><small>Мои объявления</small><b>{myOffers.filter(o=>o.status==='active').length}</b><button onClick={()=>setTab('Ордера')}>Управлять <ChevronRight size={14}/></button></div></div>
    <div className="home-level-card"><div><span className="section-kicker">ТВОЙ СТАТУС</span><b>{profileStats.level}</b><small>Оборот по завершённым сделкам: {money(profileStats.turnover_rub)} ₽</small></div><div className="level-mark">✦</div></div>
    <div className="home-links-grid"><button onClick={()=>setTab('Рефералы')}><Users size={19}/><span><b>Рефералы</b><small>{referralCount} приглашено</small></span><ChevronRight size={16}/></button><button onClick={()=>{setTab('Профиль');setSupportOpen(true)}}><Headphones size={19}/><span><b>Поддержка</b><small>Связаться с командой</small></span><ChevronRight size={16}/></button></div>
    <div className="home-info-note"><ShieldCheck size={17}/><span>Курс и лимиты задаёт автор каждого объявления. Проверяй условия перед созданием заявки.</span></div>
  </section>
    const renderOrders = () => <section className="page-section orders-page bybit-page">
    <div className="page-heading"><span className="section-kicker">ZENVEX · P2P EXCHANGE</span><h1>Ордера<span>.</span></h1><p>Создавай объявления или управляй своими сделками.</p></div>
    <div className="p2p-create-panel">
      <div className="p2p-panel-heading"><div><b>Создать объявление</b><small>Установи собственный курс и лимиты</small></div><span>НОВОЕ</span></div>
      <div className="p2p-side-switch"><button className={offerSide==='buy'?'active':''} onClick={()=>setOfferSide('buy')}>Покупаю USDT</button><button className={offerSide==='sell'?'active':''} onClick={()=>setOfferSide('sell')}>Продаю USDT</button></div>
      <label>Цена за 1 USDT · RUB</label><input className="market-input" value={offerPrice} onChange={e=>setOfferPrice(e.target.value)} inputMode="decimal" placeholder="Укажи свой курс"/>
      <div className="offer-form-grid"><div><label>Мин. сумма USDT</label><input className="market-input" value={offerMin} onChange={e=>setOfferMin(e.target.value)} inputMode="decimal" placeholder="Минимум"/></div><div><label>Макс. сумма USDT</label><input className="market-input" value={offerMax} onChange={e=>setOfferMax(e.target.value)} inputMode="decimal" placeholder="Максимум"/></div></div>
      <label>Объём объявления · USDT</label><input className="market-input" value={offerAvailable} onChange={e=>setOfferAvailable(e.target.value)} inputMode="decimal" placeholder="Сколько доступно"/>
      <label>Условия и способ оплаты</label><textarea className="market-input" rows={3} value={offerTerms} onChange={e=>setOfferTerms(e.target.value)} placeholder="Напиши условия сделки и доступные способы оплаты"/>
      <button className="primary-button" onClick={publishOffer}>Опубликовать объявление <ArrowRight size={16}/></button>
    </div>
    <div className="list-heading"><b>Мои объявления</b><span>{myOffers.length}</span></div>
    <div className="order-list">{myOffers.length===0?<div className="empty-state">У тебя пока нет объявлений. Создай первое выше.</div>:myOffers.map(o=><article className="staff-offer-row" key={o.id}><div className="staff-offer-info"><b>{o.side==='buy'?'Покупаю':'Продаю'} USDT · {money(Number(o.price))} ₽</b><small>Лимит {money(Number(o.min_amount))}–{money(Number(o.max_amount))} USDT · доступно {money(Number(o.available_amount))}</small><small>Статус: {o.status==='active'?'Активно':o.status==='paused'?'Пауза':'Закрыто'}</small></div><div className="staff-offer-actions"><select value={o.status} onChange={e=>apiRequest('/api/offers/'+o.id+'/status','POST',{status:e.target.value}).then(async()=>{const [m,f]=await Promise.all([apiRequest('/api/offers?mine=1'),apiRequest('/api/offers')]);setMyOffers(m.offers||[]);setOffers(f.offers||[]);showNotice('Статус объявления обновлён')}).catch(err=>showNotice('Не удалось изменить объявление: '+err.message))}><option value="active">Активно</option><option value="paused">Пауза</option><option value="closed">Закрыть</option></select><button className="delete-offer-button" onClick={()=>deleteOffer(o)} title="Удалить объявление"><LogOut size={14}/> Удалить</button></div></article>)}</div>
    <div className="orders-tabs"><button className={orderFilter==='all'?'active':''} onClick={()=>setOrderFilter('all')}>Все сделки</button><button className={orderFilter==='open'?'active':''} onClick={()=>setOrderFilter('open')}>Активные</button><button className={orderFilter==='history'?'active':''} onClick={()=>setOrderFilter('history')}>История</button></div>
    <div className="order-list bybit-order-list">{visibleOrders.length===0?<div className="empty-state">Здесь появятся сделки после отклика на объявление.</div>:visibleOrders.map(o=><article className="bybit-order" key={o.id}><div className="bybit-order-top"><b>USDT / RUB <small>№{o.id}</small></b><span className={'order-state state-'+o.status}>{o.status==='created'?'Ожидает':o.status==='accepted'?'В работе':o.status==='completed'?'Завершён':o.status==='cancelled'?'Отменён':'Спор'}</span></div><div className="bybit-order-grid"><div><small>Дата</small><b>{dateTime(new Date(o.created_at).getTime())}</b></div><div><small>Количество</small><b>{money(Number(o.amount))} USDT</b></div><div><small>Курс</small><b>{money(Number(o.price))} ₽</b></div><div><small>Сумма</small><b>{money(Number(o.amount)*Number(o.price))} ₽</b></div></div><div className="bybit-order-bottom"><span>Объявление №{o.offer_id} · Контрагент: {o.counterparty_name||'Участник'}</span></div>{o.status==='completed'&&!o.rated_by_me&&<div className="order-rating-box"><b>Оцени контрагента</b><div className="rating-stars">{[1,2,3,4,5].map(n=><button key={n} className={(ratingDrafts[o.id]?.score||5)>=n?'selected':''} onClick={()=>setRatingDrafts(prev=>({...prev,[o.id]:{score:n,comment:prev[o.id]?.comment||''}}))}>★</button>)}</div><input className="market-input" value={ratingDrafts[o.id]?.comment||''} onChange={e=>setRatingDrafts(prev=>({...prev,[o.id]:{score:prev[o.id]?.score||5,comment:e.target.value}}))} placeholder="Комментарий (необязательно)"/><button className="secondary-button" onClick={()=>apiRequest('/api/orders/'+o.id+'/rating','POST',{score:ratingDrafts[o.id]?.score||5,comment:ratingDrafts[o.id]?.comment||''}).then(async()=>{const r=await apiRequest('/api/orders');setServerOrders(r.orders||[]);showNotice('Оценка отправлена')}).catch(e=>showNotice('Не удалось оценить: '+e.message))}>Отправить оценку</button></div>}{o.status==='completed'&&o.rated_by_me&&<div className="rating-sent">Ты уже оценил этого участника</div>}</article>)}</div>
    <div className="home-info-note"><ShieldCheck size={17}/><span>Статус «Завершён» учитывается в обороте только после отметки сотрудником. Само приложение не проводит оплату и перевод USDT.</span></div>
  </section>

  const visibleOffers = offers.filter(o=>(marketSide==='all'||(marketSide==='sell'?o.side==='sell':o.side==='buy')) && (!marketSearch.trim() || [o.owner_name,o.terms,String(o.price),String(o.id)].join(' ').toLowerCase().includes(marketSearch.toLowerCase()))).sort((a,b)=>marketSide==='sell'?Number(a.price)-Number(b.price):marketSide==='buy'?Number(b.price)-Number(a.price):0)
  const renderMarket = () => <section className="page-section bybit-market">
    <div className="page-heading"><span className="section-kicker">ZENVEX · P2P</span><h1>P2P-объявления<span>.</span></h1><p>Объявления участников. Курс устанавливает автор объявления.</p></div>
    <input className="market-search-input" value={marketSearch} onChange={e=>setMarketSearch(e.target.value)} placeholder="Поиск по продавцу, курсу или условиям…"/>
    <div className="p2p-market-tabs"><button className={marketSide==='sell'?'active':''} onClick={()=>setMarketSide('sell')}>Купить USDT</button><button className={marketSide==='buy'?'active':''} onClick={()=>setMarketSide('buy')}>Продать USDT</button><button className={marketSide==='all'?'active':''} onClick={()=>setMarketSide('all')}>Все</button></div>
    <div className="market-list-heading"><b>{marketSide==='sell'?'Продавцы USDT':marketSide==='buy'?'Покупатели USDT':'Все объявления'}</b><span>{visibleOffers.length} объявлений</span></div>
    <div className="p2p-table-head"><span>Пользователь</span><span>Цена / лимиты</span><span></span></div>
    {marketLoading?<div className="empty-state">Загружаем объявления…</div>:visibleOffers.length===0?<div className="empty-state">Нет подходящих объявлений. Попробуй другую вкладку.</div>:<div className="order-list">{visibleOffers.map(o=><article className="p2p-ad-card" key={o.id}><div className="p2p-ad-user"><div className="order-icon"><Users size={17}/></div><div><b>{o.owner_name||'Участник'} {o.verified_maker&&<span className="verified-maker-badge" title="Проверенный мейкер">✓</span>}</b><small>Объявление №{o.id}</small></div></div><div className="p2p-ad-price"><b>{money(Number(o.price))} ₽</b><small>{money(Number(o.min_amount))}–{money(Number(o.max_amount))} USDT</small><small>Доступно {money(Number(o.available_amount))} USDT</small></div><div className="p2p-ad-action"><button className={o.side==='sell'?'buy-ad':'sell-ad'} onClick={()=>createServerOrder(o)}>{o.side==='sell'?'Купить':'Продать'}</button></div>{o.terms&&<p className="p2p-ad-terms">{o.terms}</p>}</article>)}</div>}
    <div className="home-info-note"><ShieldCheck size={17}/><span>Сравни курс, лимиты и условия. Не подтверждай оплату, пока не проверил реквизиты и поступление средств.</span></div>
  </section>
    const renderReferrals = () => <section className="page-section">
    <div className="page-heading"><span className="section-kicker">ZENVEX PARTNERS</span><h1>Партнёры<span>.</span></h1><p>Приглашай активных участников и получи отметку проверенного мейкера.</p></div>
    <div className="partner-hero"><div className="partner-symbol"><Users size={25}/></div><span className="section-kicker">ТВОЯ РЕФЕРАЛЬНАЯ ССЫЛКА</span><h2>{referralCode}</h2><p>Приглашай людей в ZENVEX. Мы отдельно считаем регистрации, публикации объявлений и реальную активность по завершённым сделкам.</p><button className="secondary-button" onClick={()=>copy('https://t.me/EXCHANGEUSDTagent?start='+referralCode,'Реферальная ссылка')}><Copy size={15}/> Скопировать ссылку</button></div>
    <div className="summary-card partner-stats"><div><span>Перешли / запустили</span><b>{referralCount}</b></div><div><span>Создали объявление</span><b>{referralStats.published}</b></div></div>
    <div className="summary-card partner-stats"><div><span>Активные партнёры</span><b>{referralStats.active} / 25</b></div><div><span>Их оборот</span><b>{money(referralStats.referred_turnover_rub)} ₽</b></div></div>
    <div className="inline-panel partner-progress"><b>{referralStats.verified_maker?'✓ Проверенный мейкер':'До отметки проверенного мейкера'}</b><p>{referralStats.verified_maker?'Порог выполнен: 25 приглашённых участников создали объявления и провели хотя бы одну завершённую сделку.':`Осталось активных партнёров: ${Math.max(0,25-referralStats.active)}. Просто запуск бота не засчитывается.`}</p><div className="partner-progress-track"><span style={{width:Math.min(100,referralStats.active/25*100)+'%'}}/></div></div>
    <div className="list-heading"><b>Твои приглашения</b><span>{referralPeople.length} · SERVER</span></div>
    <div className="order-list">{referralPeople.length===0?<div className="empty-state">Пока никто не перешёл по твоей ссылке.</div>:referralPeople.map((p,i)=><article className="order-item" key={p.username||p.created_at+i}><div className="order-icon"><Users size={17}/></div><div className="order-main"><b>{p.first_name||'Пользователь Telegram'}</b><span>{p.username?'@'+p.username:'Без username'}</span><span>Запустил бота: {new Date(p.created_at).toLocaleDateString('ru-RU')}</span><span>{p.published_offer?'Объявление создано':'Объявление ещё не создано'} · Оборот: {money(Number(p.turnover_rub||0))} ₽</span></div><div className="order-side"><b className={p.is_active?'green-text':''}>{p.is_active?'Активный':'Не активен'}</b></div></article>)}</div>
    <div className="inline-panel"><b>Как получить галочку?</b><p>Нужно пригласить 25 участников, каждый из которых создаст хотя бы одно объявление и проведёт минимум одну завершённую сделку с ненулевым оборотом. Одного нажатия /start недостаточно. После достижения порога рядом с твоим именем появится отметка «Проверенный мейкер» в опубликованных объявлениях. Оборот учитывается только по ордерам со статусом «Завершён».</p></div>
  </section>

  const renderProfile = () => <section className="page-section"><div className="page-heading"><span className="section-kicker">ACCOUNT</span><h1>Профиль<span>.</span></h1><p>Аккаунт Telegram и параметры приложения.</p></div><div className="profile-card"><div className="avatar">{firstName.slice(0,1).toUpperCase()}</div><div><b>{firstName}</b><span>ID: {userId}</span>{authStatus === 'failed' && <small className="auth-debug">Причина: {authError}</small>}</div><span className="demo-tag">{authStatus === 'verified' ? 'TELEGRAM OK' : authStatus === 'checking' ? 'ПРОВЕРКА' : 'НЕ ВОШЁЛ'}</span></div><div className="summary-card profile-level-stats"><div><span>Статус</span><b>{profileStats.level}</b></div><div><span>Оборот</span><b>{money(profileStats.turnover_rub)} ₽</b></div></div><div className="summary-card"><div><span>Рейтинг</span><b>{profileStats.rating_count?Number(profileStats.rating_average).toFixed(1)+' ★':'—'}</b></div><div><span>Оценок</span><b>{profileStats.rating_count}</b></div></div><div className="summary-card"><div><span>Приглашено</span><b>{referralCount}</b></div><div><span>Сделок завершено</span><b>{profileStats.completed_orders}</b></div></div><div className="menu-card"><button onClick={()=>setSupportOpen(!supportOpen)}><span><Headphones size={18}/> Написать в поддержку</span><ChevronRight size={17}/></button><button onClick={()=>setShowFaq(!showFaq)}><span><CircleHelp size={18}/> Частые вопросы</span><ChevronRight size={17}/></button><button onClick={()=>showNotice('Правила сделки согласуются с оператором до оплаты')}><span><ShieldCheck size={18}/> Правила и безопасность</span><ChevronRight size={17}/></button><button onClick={()=>showNotice('Уведомления Telegram управляются настройками бота')}><span><Bell size={18}/> Уведомления</span><ChevronRight size={17}/></button></div><div className="list-heading"><b>Связь и наши площадки</b><span>OFFICIAL</span></div><div className="menu-card"><a href="https://t.me/ll0yd" target="_blank" rel="noreferrer"><span><Headphones size={18}/> Личная связь · @ll0yd</span><ChevronRight size={17}/></a><a href="https://t.me/lloyd_ob" target="_blank" rel="noreferrer"><span><ArrowDownUp size={18}/> Обменник · @lloyd_ob</span><ChevronRight size={17}/></a><a href="https://t.me/lloyd_ob2" target="_blank" rel="noreferrer"><span><ArrowDownUp size={18}/> Обменник · @lloyd_ob2</span><ChevronRight size={17}/></a><a href="https://t.me/lloyd_p2p" target="_blank" rel="noreferrer"><span><Users size={18}/> P2P-канал · @lloyd_p2p</span><ChevronRight size={17}/></a><a href="https://t.me/ll0yd_agent" target="_blank" rel="noreferrer"><span><Bell size={18}/> Бот · @ll0yd_agent</span><ChevronRight size={17}/></a></div>{showFaq&&<div className="inline-panel faq-panel"><b>Часто задаваемые вопросы</b><details className="faq-item"><summary>Как купить или продать USDT?</summary><p>Открой вкладку «Рынок», выбери направление и объявление. Нажми «Купить» или «Продать», укажи количество в пределах лимитов. После этого ордер появится во вкладке «Ордера».</p></details><details className="faq-item"><summary>Как создать своё объявление?</summary><p>Перейди в «Ордера», выбери «Покупаю USDT» или «Продаю USDT», укажи курс, минимальный и максимальный лимит, доступный объём и условия. Затем нажми «Опубликовать объявление».</p></details><details className="faq-item"><summary>Как удалить или приостановить объявление?</summary><p>Во вкладке «Ордера» найди своё объявление. Можно изменить его статус на «Пауза» или «Закрыть», либо удалить. Удалённое объявление исчезает с рынка, история ордеров сохраняется.</p></details><details className="faq-item"><summary>Приложение само переводит деньги и USDT?</summary><p>Нет. Приложение хранит объявления и ордера, но не принимает платежи, не хранит криптовалюту и не подтверждает поступление средств автоматически. Проверяй расчёт отдельно и не передавай пароли или seed-фразы.</p></details><details className="faq-item"><summary>Что делать, если возник спор?</summary><p>Не подтверждай завершение, если расчёт не проверен. Напиши в поддержку через профиль и приложи номер ордера и описание ситуации. Не отправляй данные карты, коды или секретные фразы.</p></details></div>}{supportOpen&&<div className="inline-panel support-panel"><b>Обращение в поддержку</b><p>Опиши вопрос. Сообщение поступит ответственному сотруднику в Telegram.</p><textarea className="market-input" rows={4} value={supportMessage} onChange={e=>setSupportMessage(e.target.value)} placeholder="Текст обращения"/><button className="primary-button" disabled={supportSending} onClick={sendSupport}>{supportSending?'Отправляем…':'Отправить обращение'}</button></div>}{['admin','superadmin'].includes(authUser?.role||'')&&<div className="inline-panel admin-panel"><b>Управление доступом</b><p>Назначай роли сотрудникам. Выдавай доступ только тем, кому доверяешь.</p><button className="secondary-button" onClick={()=>Promise.all([apiRequest('/api/admin/users'),apiRequest('/api/admin/orders')]).then(([u,o])=>{setAdminUsers(u.users||[]);setAdminOrders(o.orders||[])}).catch(e=>showNotice('Админка: '+e.message))}>Загрузить пользователей и ордера</button><button className="secondary-button" onClick={()=>loadSupportInbox('')}>Открыть поддержку</button><div className="admin-overview"><b>Пользователи: {adminUsers.length}</b><b>Ордеров: {adminOrders.length}</b><b>Оборот по завершённым: {money(adminUsers.reduce((s,u)=>s+Number(u.turnover_rub||0),0))} ₽</b></div>{adminUsers.map(u=><div className="admin-user admin-user-expanded" key={u.telegram_id}><div className="admin-user-main"><b>{u.first_name||u.telegram_id}</b><span>{u.username?'@'+u.username+' · ':''}{u.telegram_id}</span><small>Оборот: {money(Number(u.turnover_rub))} ₽ · Завершено: {u.completed_orders}</small><small>Рефералы: {u.referrals} · Рейтинг: {Number(u.rating_average||0).toFixed(1)} ({u.rating_count})</small></div><div className="admin-user-controls"><select value={u.role} disabled={u.role==='superadmin'} onChange={e=>apiRequest('/api/admin/users/'+u.telegram_id+'/role','POST',{role:e.target.value}).then(()=>{setAdminUsers(prev=>prev.map(x=>x.telegram_id===u.telegram_id?{...x,role:e.target.value}:x));showNotice('Роль обновлена')}).catch(err=>showNotice('Ошибка: '+err.message))}><option value="user">Пользователь</option><option value="operator">Оператор</option><option value="admin">Администратор</option></select><select value={u.level_override||'auto'} disabled={authUser?.role!=='superadmin'} onChange={e=>apiRequest('/api/admin/users/'+u.telegram_id+'/level','POST',{level:e.target.value==='auto'?null:e.target.value}).then(()=>{setAdminUsers(prev=>prev.map(x=>x.telegram_id===u.telegram_id?{...x,level_override:e.target.value==='auto'?null:e.target.value}:x));showNotice('Статус обновлён')}).catch(err=>showNotice('Ошибка статуса: '+err.message))}><option value="auto">Автостатус</option><option value="Новичок">Новичок</option><option value="Опытный">Опытный</option><option value="Эксперт">Эксперт</option><option value="VIP">VIP</option></select></div></div>)}<div className="list-heading"><b>Поддержка · входящие</b><span>{supportInbox.length} ДИАЛОГОВ</span></div><div className="support-admin-tools"><input className="market-input" value={supportSearch} onChange={e=>setSupportSearch(e.target.value)} onKeyDown={e=>e.key==='Enter'&&loadSupportInbox()} placeholder="Telegram ID, @username или имя"/><button className="secondary-button" onClick={()=>loadSupportInbox()} disabled={supportAdminLoading}>{supportAdminLoading?'Загрузка…':'Найти'}</button><button className="secondary-button" onClick={()=>loadSupportInbox('')}>Все</button></div><div className="support-inbox-list">{supportInbox.map(c=><button className={'support-conversation '+(supportTarget?.telegram_id===c.telegram_id?'selected':'')} key={c.telegram_id} onClick={()=>openSupportThread(c)}><span><b>{c.first_name||'Пользователь'} {c.username?'· @'+c.username:''}</b><small>ID: {c.telegram_id} · {c.message_count} сообщ.</small><small>{c.last_direction==='in'?'Входящее: ':'Ответ: '}{c.last_message}</small></span><ChevronRight size={16}/></button>)}{supportInbox.length===0&&<div className="empty-state">Загрузи входящие обращения или найди пользователя по ID / username.</div>}</div>{supportTarget&&<div className="support-thread"><div className="support-thread-head"><b>Диалог: {supportTarget.first_name} {supportTarget.username?'@'+supportTarget.username:''}</b><small>ID: {supportTarget.telegram_id}</small></div><div className="support-thread-messages">{supportThread.map(m=><div className={'support-bubble '+(m.direction==='out'?'out':'in')} key={m.id}><small>{m.direction==='out'?'Поддержка':'Пользователь'} · {dateTime(new Date(m.created_at).getTime())}</small><p>{m.message}</p></div>)}</div><textarea className="market-input" rows={3} value={supportReply} onChange={e=>setSupportReply(e.target.value)} placeholder="Напиши ответ пользователю…"/><button className="primary-button" disabled={!supportReply.trim()} onClick={sendSupportReply}>Ответить в Telegram</button><button className="secondary-button" onClick={()=>copy('/reply '+supportTarget.telegram_id+' ','Команду ответа')}>Скопировать команду для бота</button></div>}<div className="list-heading"><b>Последние ордера</b><span>{adminOrders.length}</span></div>{adminOrders.map(o=><div className="admin-order-row" key={o.id}><b>#{o.id} · {money(Number(o.amount))} USDT</b><span>{o.buyer_name||o.buyer_id} → {o.seller_name||o.seller_id}</span><small>{money(Number(o.price))} ₽ · {o.status} · {dateTime(new Date(o.created_at).getTime())}</small><select value={o.status} onChange={e=>apiRequest('/api/orders/'+o.id+'/status','POST',{status:e.target.value}).then(()=>apiRequest('/api/admin/orders')).then(r=>{setAdminOrders(r.orders||[]);showNotice('Статус ордера обновлён')}).catch(err=>showNotice('Ошибка ордера: '+err.message))}><option value="created">Создан</option><option value="accepted">В работе</option><option value="completed">Завершён</option><option value="cancelled">Отменён</option><option value="disputed">Спор</option></select></div>)}</div>}<div className="disclaimer-card"><LogOut size={18}/><p>Не вводи seed-фразы, пароли, данные банковских карт или другую платёжную информацию.</p></div></section>

  return <main className="app-shell"><div className="ambient ambient-one"/><div className="ambient ambient-two"/><header className="topbar"><button className="brand brand-button" onClick={()=>setTab('Обмен')}><span className="brand-mark">Z</span><span>ZENVEX<span className="brand-accent"> / EXCHANGE</span></span></button><div className="top-actions"><span className="demo-pill"><span/> ONLINE</span><button className="icon-button" aria-label="Уведомления" onClick={()=>showNotice('Новых уведомлений нет')}><Bell size={18}/></button></div></header>
    {tab==='Обмен'&&renderExchange()}{tab==='Ордера'&&renderOrders()}{tab==='Объявления'&&renderMarket()}{tab==='Рефералы'&&renderReferrals()}{tab==='Профиль'&&renderProfile()}
    <footer className="footer-note">ZENVEX <span>•</span> USDT / RUB</footer>
    <nav className="bottom-nav" aria-label="Основная навигация">{navItems.map(({label,icon:Icon})=><button key={label} className={tab===label?'active':''} aria-current={tab===label?'page':undefined} onClick={()=>{setTab(label);setShowFaq(false)}}><Icon size={19}/><span>{label}</span></button>)}</nav>
    {notice&&<div className="toast-panel" role="status"><Check size={15}/>{notice}</div>}
  </main>
}
export default App
