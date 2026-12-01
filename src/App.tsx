import { useEffect, useState } from 'react'
import { ArrowDownUp, ArrowRight, Bell, Check, ChevronRight, CircleHelp, ClipboardList, Copy, Headphones, Home, LogOut, Plus, ShieldCheck, Users, Wallet, X } from 'lucide-react'

declare global {
  interface Window {
    Telegram?: { WebApp?: { ready: () => void; expand: () => void; setHeaderColor?: (color: string) => void; setBackgroundColor?: (color: string) => void; initDataUnsafe?: { user?: { id?: number; first_name?: string; username?: string } } } }
  }
}

type Tab = 'Обмен' | 'Ордера' | 'Объявления' | 'Рефералы' | 'Профиль'
type AuthUser = { id: string; first_name: string; username?: string | null; role?: string }
type Offer = { id: number; owner_id: string; owner_name: string; owner_username?: string | null; owner_total_orders?: number; owner_completed_orders?: number; owner_completion_rate?: number; owner_rating?: number; owner_role?: string; side: 'buy' | 'sell'; price: string; min_amount: string; max_amount: string; available_amount: string; payment_methods: string[]; terms: string; status?: string; verified_maker?: boolean }
type OrderMessage = {id:number;sender_id:string;sender_username?:string|null;message:string;created_at:string}
type ServerOrder = { id: number; offer_id: number; buyer_id: string; seller_id: string; amount: string; price: string; status: string; created_at: string; counterparty_id?: string; counterparty_name?: string; counterparty_role?: string; counterparty_verified_maker?: boolean; rated_by_me?: boolean; buyer_name?: string; seller_name?: string; buyer_username?: string; seller_username?: string; buyer_role?: string; seller_role?: string; buyer_verified_maker?: boolean; seller_verified_maker?: boolean }
type ReferralPerson = { first_name: string; username?: string | null; created_at: string; published_offer?: boolean; turnover_rub?: string | number; is_active?: boolean }
type SupportConversation = {telegram_id:string;first_name:string;username?:string|null;last_message:string;last_direction:'in'|'out';last_at:string;message_count:number}
type SupportMessage = {id:number;direction:'in'|'out';message:string;created_at:string}
type MarketQuote = { configured?: boolean; price?: number; best_buy?: number | null; best_sell?: number | null; source?: string; stale?: boolean; status?: string; sampled_at?: string; history?: Array<{price: string | number; best_buy?: string | number | null; best_sell?: string | number | null; sampled_at: string}> }
type AdminUser = { telegram_id: string; first_name: string; username?: string | null; role: string; level_override?: string | null; created_at: string; turnover_rub: string; turnover_usdt?: string; completed_orders: number; referrals: number; rating_average: string; rating_count: number; verified_maker_override?: boolean; effective_verified_maker?: boolean; active_referrals?: number; effective_level?: string }
const API_URL = 'https://ex24-telegram-api.onrender.com'

const navItems: { label: Tab; icon: typeof Home }[] = [
  { label: 'Обмен', icon: Home }, { label: 'Ордера', icon: ClipboardList }, { label: 'Объявления', icon: ArrowDownUp }, { label: 'Рефералы', icon: Users }, { label: 'Профиль', icon: Wallet },
]
const money = (n: number, digits = 2) => n.toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: digits })
const dateTime = (n: number) => new Date(n).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
const VerifiedIcon = ({size=18}:{size?:number}) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 2.2 14.7 3.7 17.8 3.8 19.2 6.5 21.8 8.2 21.2 11.3 22 14.3 19.8 16.5 18.8 19.5 15.7 20.1 12.9 21.8 10.1 20.1 7 19.5 6 16.5 3.8 14.3 4.6 11.3 4 8.2 6.6 6.5 8 3.8 11.1 3.7 12 2.2Z" fill="#2496E8"/><path d="m7.7 12.1 2.8 2.8 5.9-6" stroke="#fff" strokeWidth="2.15" strokeLinecap="round" strokeLinejoin="round"/></svg>
const AdminIcon = ({size=15}:{size?:number}) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 2.8 21.2 12 12 21.2 2.8 12 12 2.8Z" stroke="currentColor" strokeWidth="1.7"/><path d="m12 6.8 5.2 5.2-5.2 5.2L6.8 12 12 6.8Z" fill="currentColor" opacity=".9"/></svg>
const BrandMark = ({variant=0,className='',size=64}:{variant?:number;className?:string;size?:number}) => <svg className={className+' brand-mark-svg brand-mark-v'+variant} width={size} height={size} viewBox="0 0 100 100" fill="none" aria-hidden="true">
<defs><linearGradient id="brand-grad" x1="10" y1="8" x2="90" y2="94"><stop stopColor="#F4D6FF"/><stop offset=".48" stopColor="#B56BFF"/><stop offset="1" stopColor="#7132DB"/></linearGradient></defs>
{variant===0&&<path d="M17 20H87L31 72H83L70 84H11L68 32H10L17 20Z" fill="url(#brand-grad)" stroke="#EBD5FF" strokeWidth="2"/>}
{variant===1&&<><path d="M50 5 91 28V72L50 95 9 72V28L50 5Z" fill="#171020" stroke="#A96BFF" strokeWidth="3"/><path d="M27 29H74L39 66H72L63 76H25L60 39H22L27 29Z" fill="url(#brand-grad)"/></>}
{variant===2&&<><path d="M50 5 91 50 50 95 9 50 50 5Z" stroke="#A96BFF" strokeWidth="3"/><path d="M26 31H76L40 65H72L62 76H24L60 41H21L26 31Z" fill="url(#brand-grad)"/></>}
{variant===3&&<><path d="M15 22H85L35 50 85 78H15L65 50 15 22Z" fill="url(#brand-grad)" stroke="#E8C8FF" strokeWidth="2"/><path d="M15 22 65 50 15 78" stroke="#F7E7FF" strokeWidth="2"/></>}
{variant===4&&<><circle cx="50" cy="50" r="43" stroke="#9D5AFF" strokeWidth="3"/><circle cx="50" cy="50" r="34" stroke="#63349A" strokeWidth="1.5"/><path d="M26 30H77L40 64H72L62 75H23L60 41H21L26 30Z" fill="url(#brand-grad)"/></>}
{variant===5&&<><path d="M20 24H80M20 24 80 76M80 76H20" stroke="url(#brand-grad)" strokeWidth="9" strokeLinecap="square"/><path d="M80 24 20 76" stroke="#E6C5FF" strokeWidth="3"/></>}
{variant===6&&<><path d="M50 6 91 29V71L50 94 9 71V29L50 6Z" fill="#171020" stroke="#7845B5" strokeWidth="2"/><path d="M26 29H76L38 50 76 71H26L64 50 26 29Z" fill="url(#brand-grad)"/></>}
{variant===7&&<><path d="M20 18H83L80 28H43L75 68 70 82H15L20 71H54L18 31 20 18Z" fill="#552B88" opacity=".8" transform="translate(0 3)"/><path d="M18 15H84L80 27H43L76 68 71 83H13L18 70H53L16 29 18 15Z" fill="url(#brand-grad)" stroke="#F2DFFF" strokeWidth="1.6" strokeLinejoin="round"/><path d="M24 20H73L39 23H24Z" fill="#FFFFFF" opacity=".62"/><path d="M20 74H63" stroke="#EBD5FF" strokeWidth="1.3" strokeLinecap="round" opacity=".8"/></>}
{variant===8&&<><path d="M50 7 87 22V52C87 72 71 86 50 94 29 86 13 72 13 52V22L50 7Z" fill="#20132E" stroke="#9E5BE8" strokeWidth="3"/><path d="M29 31H73L40 63H70L61 73H26L60 41H25L29 31Z" fill="url(#brand-grad)"/></>}
{variant===9&&<><path d="M15 21 50 6 85 21V79L50 94 15 79V21Z" stroke="#A96BFF" strokeWidth="3"/><path d="M26 28H76L39 50 76 72H26L63 50 26 28Z" fill="url(#brand-grad)"/><circle cx="50" cy="50" r="5" fill="#F5DDFF"/></>}
</svg>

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
  const brandVariant = 8
  const [showFaq, setShowFaq] = useState(false)
  const [profileStats, setProfileStats] = useState({turnover_rub:0,turnover_usdt:0,completed_orders:0,referrals:0,active_referrals:0,level:'Новичок',rating_average:0,rating_count:0,role:'user',verified_maker:false})
  const [marketSide, setMarketSide] = useState<'all'|'buy'|'sell'>('sell')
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
  const [orderFilter, setOrderFilter] = useState('open')
  const [offerSide, setOfferSide] = useState<'buy' | 'sell'>('buy')
  const [offerPrice, setOfferPrice] = useState('')
  const [offerMin, setOfferMin] = useState('')
  const [offerMax, setOfferMax] = useState('')
  const [offerAvailable, setOfferAvailable] = useState('')
  const [offerTerms, setOfferTerms] = useState('')
  const [editingOfferId, setEditingOfferId] = useState<number|null>(null)
  const [offerComposerOpen, setOfferComposerOpen] = useState(false)
  const [orderOffer,setOrderOffer] = useState<Offer|null>(null)
  const [selectedOrder,setSelectedOrder] = useState<ServerOrder|null>(null)
  const [orderMessages,setOrderMessages] = useState<OrderMessage[]>([])
  const [orderMessageDraft,setOrderMessageDraft] = useState('')
  const [orderChatSending,setOrderChatSending] = useState(false)
  const [orderActionBusy,setOrderActionBusy] = useState(false)
  const [marketAmountFilter,setMarketAmountFilter] = useState('')
  const [marketSort,setMarketSort] = useState<'price'|'orders'>('price')
  const [orderRubAmount,setOrderRubAmount] = useState('')
  const [orderSubmitting,setOrderSubmitting] = useState(false)
  const [marketLoading, setMarketLoading] = useState(false)
  const [marketQuote, setMarketQuote] = useState<MarketQuote | null>(null)
  const [marketQuoteError, setMarketQuoteError] = useState('')
  const [supportOpen, setSupportOpen] = useState(false)
  const [supportMessage, setSupportMessage] = useState('')
  const [supportSending, setSupportSending] = useState(false)
  const [authRetry, setAuthRetry] = useState(0)
  const [publicProfile,setPublicProfile] = useState<any>(null)
  const [profileLoading,setProfileLoading] = useState(false)
  const [badgeInfo,setBadgeInfo] = useState<'verified'|'admin'|null>(null)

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
    catch (error) { const detail = error instanceof Error ? error.message : String(error); throw new Error('Сетевая ошибка при запросе ' + path + ': ' + detail) }
    const result = await response.json().catch(() => ({} as any))
    if (!response.ok || !result.ok) throw new Error((result.code || result.error || 'HTTP_'+response.status))
    return result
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
  useEffect(() => {
    if (authStatus !== 'verified') return
    let alive = true
    let refreshing = false
    const refreshOffers = async () => {
      if (refreshing || document.visibilityState === 'hidden') return
      refreshing = true
      try {
        const result = await apiRequest('/api/offers')
        if (alive) setOffers(result.offers || [])
      } catch {}
      finally { refreshing = false }
    }
    const onVisible = () => { if (document.visibilityState === 'visible') void refreshOffers() }
    const timer = window.setInterval(refreshOffers, 5000)
    document.addEventListener('visibilitychange', onVisible)
    void refreshOffers()
    return () => {
      alive = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [authStatus])

  useEffect(() => {
    if (authStatus !== 'verified' || tab !== 'Ордера') return
    let alive = true
    let busy = false
    const refreshOrdersAndMine = async () => {
      if (busy || document.visibilityState === 'hidden') return
      busy = true
      try {
        const [ordersResult, mineResult] = await Promise.all([apiRequest('/api/orders'), apiRequest('/api/offers?mine=1')])
        if (alive) { setServerOrders(ordersResult.orders || []); setMyOffers(mineResult.offers || []) }
      } catch (error:any) { if (alive) console.warn('ZENVEX order refresh failed:', error?.message || error) }
      finally { busy = false }
    }
    void refreshOrdersAndMine()
    const timer = window.setInterval(refreshOrdersAndMine, 7000)
    return () => { alive = false; window.clearInterval(timer) }
  }, [authStatus, tab])

  useEffect(() => {
    if (authStatus !== 'verified') return
    let alive = true
    const refreshQuote = async () => {
      try {
        const quote = await apiRequest('/api/market/usdt-rub')
        if (alive) { setMarketQuote(quote); setMarketQuoteError('') }
      } catch (error: any) {
        if (alive) setMarketQuoteError(error?.message || 'Рыночные данные временно недоступны')
      }
    }
    void refreshQuote()
    const timer = window.setInterval(refreshQuote, 15000)
    return () => { alive = false; window.clearInterval(timer) }
  }, [authStatus])
  useEffect(() => {
    if(authStatus!=='verified') return
    let alive=true
    const refresh=async()=>{
      try{
        const [stats,refs]=await Promise.all([apiRequest('/api/profile/stats'),apiRequest('/api/referrals')])
        if(!alive)return
        setProfileStats(stats)
        setReferralCount(refs.invited||0)
        setReferralPeople(refs.people||[])
        setReferralStats({published:refs.published||0,active:refs.active||0,referred_turnover_rub:Number(refs.referred_turnover_rub||0),verified_maker:!!refs.verified_maker,goal:refs.goal||25})
      }catch{}
    }
    const timer=window.setInterval(refresh,30000)
    return()=>{alive=false;window.clearInterval(timer)}
  },[authStatus])
  const openPublicProfile=async(id?:string)=>{
    if(!id)return
    setProfileLoading(true);setPublicProfile({loading:true})
    try{const r=await apiRequest('/api/users/'+encodeURIComponent(id)+'/profile');setPublicProfile(r.profile)}
    catch(e:any){setPublicProfile({error:e.message||'Не удалось загрузить профиль'})}
    finally{setProfileLoading(false)}
  }
  const openOrder = async (order:ServerOrder) => {
    setSelectedOrder(order); setOrderMessages([]); setOrderMessageDraft('')
    try { const r=await apiRequest('/api/orders/'+order.id+'/messages'); setOrderMessages(r.messages||[]) }
    catch(e:any) { showNotice('Ордер открыт, чат временно недоступен: '+e.message) }
  }
  const refreshOrderMessages = async (id:number) => {
    try { const r=await apiRequest('/api/orders/'+id+'/messages'); setOrderMessages(r.messages||[]) } catch {}
  }
  const sendOrderMessage = async () => {
    if(!selectedOrder || !orderMessageDraft.trim() || orderChatSending) return
    setOrderChatSending(true)
    try { await apiRequest('/api/orders/'+selectedOrder.id+'/messages','POST',{message:orderMessageDraft.trim()}); setOrderMessageDraft(''); await refreshOrderMessages(selectedOrder.id) }
    catch(e:any) { showNotice('Сообщение не отправлено: '+e.message) }
    finally { setOrderChatSending(false) }
  }
  const performOrderAction = async (action:'accept'|'mark_paid'|'complete'|'cancel'|'appeal') => {
    if(!selectedOrder || orderActionBusy) return
    const prompts:Record<string,string>={accept:'Принять этот P2P-ордер?',mark_paid:'Подтверждаешь, что отправил оплату продавцу?',complete:'Подтверждаешь получение оплаты от покупателя и завершение сделки?',cancel:'Отменить этот ордер?',appeal:'Открыть апелляцию по этому ордеру?'}
    if(!window.confirm(prompts[action])) return
    setOrderActionBusy(true)
    try {
      const r=await apiRequest('/api/orders/'+selectedOrder.id+'/action','POST',{action})
      const orders=await apiRequest('/api/orders')
      setServerOrders(orders.orders||[])
      setSelectedOrder((orders.orders||[]).find((o:ServerOrder)=>o.id===selectedOrder.id)||r.order)
      showNotice(action==='appeal'?'Апелляция открыта':action==='cancel'?'Ордер отменён':'Статус ордера обновлён')
    } catch(e:any) { showNotice('Не удалось выполнить действие: '+e.message) }
    finally { setOrderActionBusy(false) }
  }
  useEffect(()=>{
    if(!selectedOrder || authStatus!=='verified') return
    void refreshOrderMessages(selectedOrder.id)
    const timer=window.setInterval(()=>refreshOrderMessages(selectedOrder.id),3500)
    return()=>window.clearInterval(timer)
  },[selectedOrder?.id,authStatus])
  const userId = authUser?.id || (authStatus === 'checking' ? 'Проверка…' : 'Не подтверждён')
  const firstName = authUser?.first_name || 'Гость'
  const referralCode = authUser?.id ? 'ZVX' + authUser.id.slice(-6) : 'ZVXDEMO'





  const showNotice = (message: string) => { setNotice(message); window.setTimeout(() => setNotice(''), 2800) }
  const createServerOrder = (offer: Offer) => { setOrderOffer(offer); setOrderRubAmount('') }
  const submitServerOrder = async () => {
    if(!orderOffer || orderSubmitting) return
    const rub=Number(orderRubAmount.replace(',','.')),price=Number(orderOffer.price)
    const minRub=Number(orderOffer.min_amount)*price,maxRub=Math.min(Number(orderOffer.max_amount),Number(orderOffer.available_amount))*price
    const usdt=Number((rub/price).toFixed(6))
    if(!Number.isFinite(rub)||rub<=0||rub<minRub||rub>maxRub||usdt<Number(orderOffer.min_amount)||usdt>Number(orderOffer.max_amount)||usdt>Number(orderOffer.available_amount)){showNotice('Сумма должна быть в пределах '+money(minRub)+'–'+money(maxRub)+' ₽');return}
    setOrderSubmitting(true)
    try {
      await apiRequest('/api/orders','POST',{offer_id:orderOffer.id,amount:usdt})
      const [o,r]=await Promise.all([apiRequest('/api/offers'),apiRequest('/api/orders')])
      setOffers(o.offers||[]);setServerOrders(r.orders||[]);setTab('Ордера');setOrderOffer(null);setOrderRubAmount('')
      showNotice('Ордер создан: '+money(usdt,4)+' USDT · '+money(rub)+' ₽')
    } catch(error:any){showNotice('Ошибка заявки: '+(error.message||'API'))}
    finally{setOrderSubmitting(false)}
  }
  const publishOffer = async () => {
    const price=Number(offerPrice.replace(',','.')), minRub=Number(offerMin.replace(',','.')), maxRub=Number(offerMax.replace(',','.')), availableRub=Number(offerAvailable.replace(',','.'))
    if (![price,minRub,maxRub,availableRub].every(n=>Number.isFinite(n)&&n>0) || maxRub<minRub || availableRub<minRub) { showNotice('Проверь курс, RUB-лимиты и доступный объём'); return }
    const min=Number((minRub/price).toFixed(6)), max=Number((maxRub/price).toFixed(6)), available=Number((availableRub/price).toFixed(6))
    if(min<=0||max<min||available<min){showNotice('После пересчёта по курсу лимиты должны быть не меньше 0,01 USDT');return}
    try {
      const payload = { side: offerSide, price, min_amount:min, max_amount:max, available_amount:available, payment_methods: [], terms: offerTerms }
      if (editingOfferId) await apiRequest('/api/offers/'+editingOfferId,'PUT',payload)
      else await apiRequest('/api/offers', 'POST', payload)
      const [o,m] = await Promise.all([apiRequest('/api/offers'),apiRequest('/api/offers?mine=1')])
      setOffers(o.offers || []); setMyOffers(m.offers || [])
      setOfferPrice(''); setOfferMin(''); setOfferMax(''); setOfferAvailable(''); setOfferTerms(''); setEditingOfferId(null)
      setOfferComposerOpen(false); showNotice(editingOfferId?'Объявление обновлено':'Объявление опубликовано')
    } catch (error: any) { showNotice('Не удалось опубликовать: ' + (error.message || 'API')) }
  }
  const editOffer = (offer: Offer) => {
    setEditingOfferId(offer.id)
    setOfferSide(offer.side)
    setOfferPrice(String(offer.price))
    setOfferMin(String(Number(offer.min_amount)*Number(offer.price)))
    setOfferMax(String(Number(offer.max_amount)*Number(offer.price)))
    setOfferAvailable(String(Number(offer.available_amount)*Number(offer.price)))
    setOfferTerms(offer.terms||'')
    setOfferComposerOpen(true)
  }
  const openNewOffer = () => {
    setEditingOfferId(null);setOfferSide('buy');setOfferPrice('');setOfferMin('');setOfferMax('');setOfferAvailable('');setOfferTerms('');setOfferComposerOpen(true)
  }
  const cancelOfferEdit = () => {
    setEditingOfferId(null);setOfferPrice('');setOfferMin('');setOfferMax('');setOfferAvailable('');setOfferTerms('');setOfferComposerOpen(false)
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

  if (!window.Telegram?.WebApp || (authStatus === 'failed' && authError === 'Telegram не передал initData')) return <main className="telegram-only-screen"><div className="telegram-only-card"><div className="brand-mark">Z</div><div className="eyebrow">ZENVEX · DIGITAL ASSETS</div><h1>Открой ZENVEX в Telegram</h1><p>Для входа нужен защищённый запуск из бота. Вернись в бот @ZENVEXagent и нажми «Открыть ZENVEX».</p><a className="secondary-button" href="https://t.me/ZENVEXagent">Открыть основной бот</a><button className="secondary-button auth-retry" onClick={()=>{setAuthStatus('checking');setAuthError('');setAuthRetry(x=>x+1)}}>Повторить вход</button><span className="demo-pill"><span /> TELEGRAM MINI APP</span></div></main>

  const visibleOrders = serverOrders.filter(o=>orderFilter==='open'?['created','accepted','paid'].includes(o.status):orderFilter==='closed'?['completed','cancelled'].includes(o.status):o.status==='disputed')
  const renderExchange = () => {
    const history = (marketQuote?.history || []).map(point => Number(point.price)).filter(value => Number.isFinite(value) && value > 0)
    const currentPrice = Number(marketQuote?.price || 0)
    if (currentPrice > 0 && (!history.length || Math.abs(history[history.length - 1] - currentPrice) > 0.000001)) history.push(currentPrice)
    const minPrice = history.length ? Math.min(...history) : 0
    const maxPrice = history.length ? Math.max(...history) : 0
    const spread = Math.max(maxPrice - minPrice, currentPrice * 0.0008, 0.01)
    const chartCoords = history.map((value, index) => {
      const x = history.length < 2 ? 160 : 8 + index * (304 / (history.length - 1))
      const y = 84 - ((value - (minPrice - spread * 0.12)) / (spread * 1.24)) * 70
      return [x, Math.max(8, Math.min(92, y))]
    })
    const chartLine = chartCoords.map(([x,y],index) => (index ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1)).join(' ')
    const chartArea = chartLine ? chartLine + ' L 312 100 L 8 100 Z' : ''
    const firstPrice = history[0] || currentPrice
    const changePct = firstPrice > 0 && currentPrice > 0 ? ((currentPrice - firstPrice) / firstPrice) * 100 : 0
    const quoteTime = marketQuote?.sampled_at ? new Date(marketQuote.sampled_at).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit',second:'2-digit'}) : '—'
    return <section className="page-section trading-home">
    <div className="p2p-home-hero">
      <div className="p2p-home-brand"><BrandMark variant={brandVariant} size={86}/><div><span className="section-kicker">ZENVEX · P2P EXCHANGE</span><h1>P2P <em>ОБМЕН</em></h1><p>RUB <b className="pair-separator">/</b> USDT</p></div></div>
      <div className="p2p-hero-copy"><span className="p2p-hero-eyebrow"><i/> P2P PLATFORM · RUB / USDT</span><p>Обменивай USDT напрямую с участниками. Выбирай условия, контролируй каждый этап сделки.</p></div>
      <div className="p2p-home-tags"><span><i/> Быстрый обмен</span><span><ShieldCheck size={12}/> Контроль сделки</span><span><ArrowDownUp size={12}/> TRC20 · USDT</span></div>
    </div>
    <section className="p2p-trust-panel">
      <div className="p2p-trust-heading"><span className="section-kicker">ZEN / SECURITY</span><b>Безопасность и контроль</b><small>Важные этапы сделки всегда под рукой</small></div>
      <div className="p2p-trust-grid">
        <article><span className="p2p-trust-icon"><ShieldCheck size={19}/></span><b>Защита аккаунта</b><small>Вход через Telegram и проверка доступа</small></article>
        <article><span className="p2p-trust-icon"><ClipboardList size={19}/></span><b>Контроль ордера</b><small>Статусы и детали сделки в одном месте</small></article>
        <article><span className="p2p-trust-icon"><Headphones size={19}/></span><b>Поддержка</b><small>Помощь по вопросам работы платформы</small></article>
      </div>
      <div className="p2p-trust-note"><ShieldCheck size={13}/> Никому не сообщай коды Telegram и не подтверждай оплату, пока не проверишь поступление средств.</div>
    </section>
    <section className="p2p-live-chart" aria-label="Рыночный курс USDT к рублю">
      <div className="p2p-chart-head"><div><span className="section-kicker">LIVE MARKET DATA</span><h2>USDT <i>/</i> RUB</h2></div><span className={'p2p-chart-status '+(marketQuote?.price&&!marketQuote.stale?'live':'stale')}><i/>{marketQuote?.price?(marketQuote.stale?'ЗАДЕРЖКА':'LIVE'):'НЕТ ДАННЫХ'}</span></div>
      {marketQuote?.price ? <>
        <div className="p2p-chart-price"><b>{money(currentPrice,2)} ₽</b><span className={changePct>=0?'up':'down'}>{changePct>=0?'+':''}{changePct.toFixed(2)}% <small>за период графика</small></span></div>
        <div className="p2p-chart-canvas"><svg viewBox="0 0 320 100" preserveAspectRatio="none" role="img" aria-label="История реальных рыночных котировок"><defs><linearGradient id="market-area" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#ad6bff" stopOpacity=".34"/><stop offset="1" stopColor="#ad6bff" stopOpacity="0"/></linearGradient></defs><path className="p2p-chart-area" d={chartArea} fill="url(#market-area)"/><path className="p2p-chart-line" d={chartLine} fill="none" stroke="#b879ff" strokeWidth="2.2" vectorEffect="non-scaling-stroke"/><circle className="p2p-chart-last-dot" cx={chartCoords.length?chartCoords[chartCoords.length-1][0]:160} cy={chartCoords.length?chartCoords[chartCoords.length-1][1]:50} r="3"/></svg></div>
        <div className="p2p-chart-foot"><span>Покупка: <b>{marketQuote.best_buy?money(Number(marketQuote.best_buy),2)+' ₽':'—'}</b></span><span>Продажа: <b>{marketQuote.best_sell?money(Number(marketQuote.best_sell),2)+' ₽':'—'}</b></span><small>Источник: {marketQuote.source||'Рыночные котировки'} · обновлено {quoteTime}</small></div>
      </> : <div className="p2p-chart-empty"><b>{marketQuoteError?'Котировки временно недоступны':'Загружаем реальные котировки'}</b><p>{marketQuoteError||'График появится после получения первых рыночных данных. Значения не подменяются фиксированным курсом.'}</p></div>}
    </section>
    <div className="p2p-home-actions">
      <button className="p2p-home-action p2p-home-buy" onClick={()=>{setMarketSide('sell');setTab('Объявления')}}><span className="p2p-action-index">01 / BUY</span><span className="p2p-action-main"><b>Купить USDT</b><ArrowRight size={20}/></span><small>Оплата RUB · выбрать продавца</small></button>
      <button className="p2p-home-action p2p-home-sell" onClick={()=>{setMarketSide('buy');setTab('Объявления')}}><span className="p2p-action-index">02 / SELL</span><span className="p2p-action-main"><b>Продать USDT</b><ArrowRight size={20}/></span><small>Получить RUB · выбрать покупателя</small></button>
    </div>
    <div className="p2p-home-section-head"><div><span className="section-kicker">ОБМЕН МЕЖДУ УЧАСТНИКАМИ</span><h2>P2P-объявления</h2></div><button className="text-link" onClick={()=>setTab('Объявления')}>Все P2P <ArrowRight size={15}/></button></div>
    <div className="p2p-home-offers">
      {offers.slice(0,4).map((offer,i)=><article className="p2p-home-offer" key={offer.id} style={{animationDelay:(i*60)+'ms'}}>
        <div className="p2p-home-offer-user"><span className="p2p-home-avatar">{(offer.owner_name||'Z').slice(0,1).toUpperCase()}</span><div><button className="profile-name-link" onClick={()=>openPublicProfile(offer.owner_id)}>{offer.owner_name||'Участник ZENVEX'}</button><small>{(offer.owner_role==='admin'||offer.owner_role==='superadmin')&&<button className="staff-badge staff-admin badge-trigger" onClick={()=>setBadgeInfo('admin')}><AdminIcon/> ADMIN</button>}{offer.owner_role==='operator'&&<span className="staff-badge staff-operator">◆ TEAM</span>}{offer.verified_maker&&<button className="verified-maker-icon badge-trigger" title="Проверенный мейкер" aria-label="Проверенный мейкер" onClick={()=>setBadgeInfo('verified')}><VerifiedIcon size={18}/></button>}{offer.owner_role==='user'&&!offer.verified_maker?'P2P участник':null}</small></div></div>
        <div className="p2p-home-rate"><b>{money(Number(offer.price))} ₽</b><small>за 1 USDT</small></div>
        <div className="p2p-home-limits"><span>Лимит <b>{money(Number(offer.min_amount))}–{money(Number(offer.max_amount))} USDT</b></span><span>Доступно <b>{money(Number(offer.available_amount))} USDT</b></span></div>
        <button onClick={()=>createServerOrder(offer)}>{offer.side==='sell'?'Купить USDT':'Продать USDT'} <ArrowRight size={15}/></button>
      </article>)}
      {!offers.length&&<div className="p2p-home-empty"><div className="p2p-empty-mark"><BrandMark variant={brandVariant} size={38}/></div><b>Пока нет активных объявлений</b><p>Новые предложения участников появятся здесь.</p><button className="secondary-button" onClick={()=>setTab('Объявления')}>Открыть объявления</button></div>}
    </div>
    <div className="p2p-home-shortcuts"><button onClick={()=>setTab('Ордера')}><ClipboardList size={18}/><span><b>Мои ордера</b><small>{serverOrders.length} сделок и заявок</small></span><ChevronRight size={17}/></button><button onClick={()=>setTab('Рефералы')}><Users size={18}/><span><b>Партнёрская программа</b><small>{referralCount} приглашённых</small></span><ChevronRight size={17}/></button></div>
  </section>
  }
  const updateOrderStatus = async (orderId:number,status:'accepted'|'completed'|'cancelled'|'disputed') => {
    try {
      await apiRequest('/api/orders/'+orderId+'/status','POST',{status})
      const [ordersResult,statsResult] = await Promise.all([apiRequest('/api/orders'),apiRequest('/api/profile/stats').catch(()=>null)])
      setServerOrders(ordersResult.orders||[])
      if(statsResult?.stats) setProfileStats(statsResult.stats)
      showNotice(status==='accepted'?'Ордер взят в работу':status==='completed'?'Ордер отмечен завершённым':status==='cancelled'?'Ордер отменён':'Ордер переведён в спор')
    } catch(error:any) { showNotice('Не удалось обновить ордер: '+(error?.message||'ошибка')) }
  }
  const renderOrders = () => <section className="page-section orders-page bybit-page">
    <div className="page-heading"><span className="section-kicker">ZENVEX · P2P DESK</span><h1>Ордера<span>.</span></h1><p>Все твои сделки, сообщения и статусы в одном месте.</p></div>
    <div className="orders-tabs bybit-status-tabs"><button className={orderFilter==='open'?'active':''} onClick={()=>setOrderFilter('open')}>Открытые <i>{serverOrders.filter(o=>['created','accepted','paid'].includes(o.status)).length}</i></button><button className={orderFilter==='closed'?'active':''} onClick={()=>setOrderFilter('closed')}>Закрытые <i>{serverOrders.filter(o=>['completed','cancelled'].includes(o.status)).length}</i></button><button className={orderFilter==='appeals'?'active':''} onClick={()=>setOrderFilter('appeals')}>На апелляции <i>{serverOrders.filter(o=>o.status==='disputed').length}</i></button></div>
    <div className="orders-subfilters"><span>Все сделки</span><span>Покупка и продажа USDT</span></div>
    <div className="order-list bybit-order-list">{visibleOrders.length===0?<div className="empty-state">В этом разделе пока нет ордеров.</div>:visibleOrders.map(o=>{
      const isBuyer=o.buyer_id===authUser?.id
      const nick=isBuyer?o.seller_username:o.buyer_username
      const statusText=o.status==='created'?'Ожидает принятия':o.status==='accepted'?'Ожидает оплаты':o.status==='paid'?'Оплата отмечена':o.status==='completed'?'Завершён':o.status==='cancelled'?'Отменён':'На апелляции'
      return <article className="bybit-order bybit-order-row" key={o.id} onClick={()=>openOrder(o)}>
        <div className="bybit-order-title"><b className={isBuyer?'order-buy-label':'order-sell-label'}>{isBuyer?'Покупка':'Продажа'} USDT</b><span className={'order-state state-'+o.status}>{statusText}</span></div>
        <div className="bybit-order-values"><div><small>Сумма RUB</small><b>{money(Number(o.amount)*Number(o.price))} RUB</b></div><div><small>Цена</small><b>{money(Number(o.price))} RUB</b></div><div><small>Количество USDT</small><b>{money(Number(o.amount),4)} USDT</b></div></div>
        <div className="bybit-order-meta"><span>Ордер №{o.id}</span><span className="order-counterparty">@{nick||'telegram_user'}</span><time>{dateTime(new Date(o.created_at).getTime())}</time></div>
        <button className="order-open-button" onClick={e=>{e.stopPropagation();void openOrder(o)}}>Открыть ордер <ChevronRight size={14}/></button>
      </article>
    })}</div>
    <section className="order-ads-management">
      <div className="list-heading offer-management-heading"><b>Мои объявления</b><div><span>{myOffers.length}</span><button className="offer-create-button" onClick={openNewOffer} aria-label="Создать объявление"><Plus size={18}/></button></div></div>
      <div className="offer-management-list">{myOffers.length===0?<div className="empty-state">У тебя пока нет объявлений. Нажми «+», чтобы создать первое.</div>:myOffers.map(o=><article className="bybit-order-row offer-management-card" key={o.id}>
        <div className="bybit-order-title"><b className={o.side==='buy'?'order-buy-label':'order-sell-label'}>{o.side==='buy'?'Покупаю':'Продаю'} USDT · {money(Number(o.price))} ₽</b><span className={'order-state '+(o.status==='active'?'state-active':o.status==='paused'?'state-cancelled':'state-completed')}>{o.status==='active'?'Активно':o.status==='paused'?'Пауза':'Закрыто'}</span></div>
        <div className="bybit-order-values offer-management-values"><div><small>Лимит</small><b>{money(Number(o.min_amount)*Number(o.price),0)}–{money(Number(o.max_amount)*Number(o.price),0)} RUB</b></div><div><small>Доступно</small><b>{money(Number(o.available_amount),4)} USDT</b></div><div><small>Курс</small><b>{money(Number(o.price),2)} RUB</b></div></div>
        <div className="offer-management-actions"><button className="secondary-button" disabled={o.status==="closed"} onClick={()=>editOffer(o)}>Редактировать</button><select aria-label="Статус объявления" value={o.status} onChange={e=>apiRequest('/api/offers/'+o.id+'/status','POST',{status:e.target.value}).then(async()=>{const [m,f]=await Promise.all([apiRequest('/api/offers?mine=1'),apiRequest('/api/offers')]);setMyOffers(m.offers||[]);setOffers(f.offers||[]);showNotice('Статус объявления обновлён')}).catch(err=>showNotice('Не удалось изменить объявление: '+err.message))}><option value="active">Активно</option><option value="paused">Пауза</option><option value="closed">Закрыть</option></select><button className="delete-offer-button" onClick={()=>deleteOffer(o)}><LogOut size={14}/> Удалить</button></div>
      </article>)}</div>
    </section>
    <div className="home-info-note"><ShieldCheck size={17}/><span>Чат доступен только участникам сделки. Не переходи в сторонние мессенджеры и не сообщай коды Telegram.</span></div>
    {offerComposerOpen&&<div className="zenvex-modal-backdrop offer-composer-backdrop" onClick={()=>setOfferComposerOpen(false)}><section className="zenvex-order-detail offer-composer-modal" onClick={e=>e.stopPropagation()}>
      <div className="order-detail-header"><div><span className="section-kicker">ZENVEX · P2P AD</span><h2>{editingOfferId?'Редактировать объявление':'Новое объявление'}</h2><small>Заполни параметры и опубликуй предложение</small></div><button className="zenvex-modal-close" onClick={()=>setOfferComposerOpen(false)} aria-label="Закрыть"><X size={18}/></button></div>
      <div className="p2p-create-panel">
        <div className="p2p-side-switch"><button className={offerSide==='buy'?'active':''} onClick={()=>setOfferSide('buy')}>Покупаю USDT</button><button className={offerSide==='sell'?'active':''} onClick={()=>setOfferSide('sell')}>Продаю USDT</button></div>
        <label>Цена за 1 USDT · RUB</label><input className="market-input" value={offerPrice} onChange={e=>setOfferPrice(e.target.value)} inputMode="decimal" placeholder="Укажи свой курс"/>
        <div className="offer-form-grid"><div><label>Мин. сумма · RUB</label><input className="market-input" value={offerMin} onChange={e=>setOfferMin(e.target.value)} inputMode="decimal" placeholder="Минимум ₽"/><small className="amount-convert-hint">≈ {Number(offerPrice)>0&&Number(offerMin)>0?money(Number(offerMin.replace(',','.'))/Number(offerPrice))+' USDT':'— USDT'}</small></div><div><label>Макс. сумма · RUB</label><input className="market-input" value={offerMax} onChange={e=>setOfferMax(e.target.value)} inputMode="decimal" placeholder="Максимум ₽"/><small className="amount-convert-hint">≈ {Number(offerPrice)>0&&Number(offerMax)>0?money(Number(offerMax.replace(',','.'))/Number(offerPrice))+' USDT':'— USDT'}</small></div></div>
        <label>Объём объявления · RUB</label><input className="market-input" value={offerAvailable} onChange={e=>setOfferAvailable(e.target.value)} inputMode="decimal" placeholder="Сколько рублей доступно"/><small className="amount-convert-hint">Объём в USDT: {Number(offerPrice)>0&&Number(offerAvailable)>0?money(Number(offerAvailable.replace(',','.'))/Number(offerPrice))+' USDT':'—'}</small>
        <label>Условия сделки</label><textarea className="market-input" rows={3} value={offerTerms} onChange={e=>setOfferTerms(e.target.value)} placeholder="Опиши условия обмена и важные детали"/>
        <div className="offer-form-actions"><button className="primary-button" onClick={publishOffer}>{editingOfferId?'Сохранить изменения':'Опубликовать объявление'} <ArrowRight size={16}/></button>{editingOfferId&&<button className="secondary-button" onClick={cancelOfferEdit}>Отмена</button>}</div>
      </div>
    </section></div>}
  </section>

  const matchesOfferSearch = (offer: Offer, query: string) => {
    const source = [offer.owner_username,offer.owner_name,offer.terms,String(offer.price),String(offer.id),...(offer.payment_methods||[])].join(' ').toLocaleLowerCase('ru').replace(/ё/g,'е')
    const compactSource = source.replace(/[^a-zа-я0-9]/g,'')
    return query.toLocaleLowerCase('ru').replace(/ё/g,'е').trim().split(/\s+/).filter(Boolean).every(token => {
      if (/^\d+$/.test(token)) return new RegExp('(^|[^0-9])'+token+'(?=$|[^0-9])').test(source)
      if (/[0-9]/.test(token)) return compactSource.includes(token.replace(/[^a-zа-я0-9]/g,''))
      return source.includes(token)
    })
  }
  const visibleOffers = offers.filter(o=>(marketSide==='all'||(marketSide==='sell'?o.side==='sell':o.side==='buy')) && (!marketSearch.trim() || matchesOfferSearch(o,marketSearch)) && (!marketAmountFilter||Number(o.min_amount)*Number(o.price)<=Number(marketAmountFilter.replace(',','.'))&&Number(o.max_amount)*Number(o.price)>=Number(marketAmountFilter.replace(',','.')))).sort((a,b)=>marketSort==='price'?(marketSide==='sell'?Number(a.price)-Number(b.price):Number(b.price)-Number(a.price)):Number(b.owner_total_orders||0)-Number(a.owner_total_orders||0))
  const renderMarket = () => <section className="page-section bybit-market">
    <div className="page-heading"><span className="section-kicker">ZENVEX · P2P MARKET</span><h1>P2P<span>.</span></h1><p>Выбирай встречное предложение напрямую у участника.</p></div>
    <input className="market-search-input" value={marketSearch} onChange={e=>setMarketSearch(e.target.value)} placeholder="Поиск: @ник, 1–3 лица, 3 лица, условия…"/>
    <div className="p2p-market-tabs"><button className={marketSide==='sell'?'active':''} onClick={()=>setMarketSide('sell')}>Покупка</button><button className={marketSide==='buy'?'active':''} onClick={()=>setMarketSide('buy')}>Продажа</button></div>
    <div className="bybit-market-filters"><label>Сумма RUB<input className="market-input" inputMode="decimal" value={marketAmountFilter} onChange={e=>setMarketAmountFilter(e.target.value)} placeholder="Любая сумма"/></label><label>Сортировка<select className="market-input" value={marketSort} onChange={e=>setMarketSort(e.target.value as 'price'|'orders')}><option value="price">По цене</option><option value="orders">По числу сделок</option></select></label></div>
    <div className="market-list-heading"><b>{marketSide==='sell'?'Купить USDT':marketSide==='buy'?'Продать USDT':'Все предложения'}</b><span>{visibleOffers.length} объявлений</span></div>
    {marketLoading?<div className="empty-state">Загружаем P2P-объявления…</div>:visibleOffers.length===0?<div className="empty-state">Нет подходящих объявлений. Измени фильтры или попробуй позже.</div>:<div className="bybit-market-list">{visibleOffers.map(o=><article className="bybit-maker-card" key={o.id}>
      <div className="bybit-maker-top"><div className="bybit-maker-identity"><span className="bybit-maker-avatar">{(o.owner_username||o.owner_name||'U').slice(0,1).toUpperCase()}</span><div><b>@{o.owner_username||'telegram_user'}</b><small>{o.owner_total_orders||0} ордеров · {o.owner_completion_rate||0}% завершено {Number(o.owner_rating)>0?'· ★ '+o.owner_rating:''}</small></div>{o.verified_maker&&<button className="verified-maker-icon badge-trigger" onClick={()=>setBadgeInfo('verified')} title="Проверенный мейкер"><VerifiedIcon size={16}/></button>}{['admin','superadmin'].includes(o.owner_role||'')&&<button className="staff-badge staff-admin badge-trigger" onClick={()=>setBadgeInfo('admin')}><AdminIcon/> ADMIN</button>}</div>
      <button className="profile-name-link" onClick={()=>openPublicProfile(o.owner_id)}>Профиль</button></div>
      <div className="bybit-maker-price"><b>{money(Number(o.price),2)} ₽</b><span>за 1 USDT</span></div>
      <div className="bybit-maker-stats"><div><small>Лимиты</small><b>{money(Number(o.min_amount)*Number(o.price),0)} – {money(Number(o.max_amount)*Number(o.price),0)} RUB</b></div><div><small>Доступно</small><b>{money(Number(o.available_amount),4)} USDT</b></div></div>
      {o.terms&&<p className="bybit-maker-terms">{o.terms}</p>}
      <div className="bybit-maker-bottom"><span>Условия сделки · USDT / RUB</span><button className={o.side==='sell'?'buy-ad':'sell-ad'} onClick={()=>createServerOrder(o)}>{o.side==='sell'?'Купить USDT':'Продать USDT'}</button></div>
    </article>)}</div>}
    <div className="home-info-note"><ShieldCheck size={17}/><span>Проверяй ник контрагента и условия до создания ордера. Платформа не принимает банковские платежи и не выполняет автоматический перевод USDT.</span></div>
  </section>

  const renderReferrals = () => <section className="page-section referrals-page">
    <div className="page-heading"><span className="section-kicker">ZENVEX PARTNER PROGRAM</span><h1>Твоя сеть.<br/><span>Твой статус.</span></h1><p>Приглашай активных участников в P2P-маркет ZENVEX и отслеживай их прогресс.</p></div>
    <div className="referral-link-card"><span className="section-kicker">ТВОЯ ПЕРСОНАЛЬНАЯ ССЫЛКА</span><b>{referralCode}</b><p>Каждый участник, который зарегистрируется по твоей ссылке, появится в списке приглашений.</p><button className="primary-button" onClick={()=>copy('https://t.me/ZENVEXagent?start='+referralCode,'Реферальная ссылка')}><Copy size={15}/> Скопировать приглашение</button></div>
    <div className="referral-metrics"><div><small>ПРИГЛАШЕНО</small><b>{referralCount}</b><span>всего регистраций</span></div><div><small>АКТИВНЫЕ</small><b>{referralStats.active}<i> / 25</i></b><span>выполнили условия</span></div><div><small>ОБОРОТ СЕТИ</small><b>{money(Number(referralStats.referred_turnover_rub/90))} USDT</b><span>по завершённым сделкам</span></div></div>
    <div className="referral-progress-card"><div className="referral-progress-top"><div><span className="section-kicker">VERIFIED MAKER</span><h2>{referralStats.verified_maker?'Статус получен':'Путь к галочке'}</h2></div><span className="referral-progress-count">{referralStats.active}/25</span></div><p>{referralStats.verified_maker?'Ты выполнил условия программы. Отметка проверенного мейкера доступна в твоих объявлениях.':`Осталось активных партнёров: ${Math.max(0,25-referralStats.active)}. Одного запуска бота недостаточно.`}</p><div className="referral-progress-track"><span style={{width:Math.min(100,referralStats.active/25*100)+'%'}}/></div><small>Учитываются приглашённые участники, которые создали объявление и завершили минимум одну сделку с ненулевым оборотом.</small></div>
    <div className="referral-list-head"><div><span className="section-kicker">YOUR NETWORK</span><h2>Приглашённые участники</h2></div><b>{referralPeople.length}</b></div>
    <div className="referral-people-list">{referralPeople.length===0?<div className="trade-empty"><div className="trade-empty-icon"><Users size={22}/></div><b>Пока нет приглашений</b><p>Скопируй свою ссылку и поделись ей. Новые участники появятся здесь.</p></div>:referralPeople.map((p,i)=><article className="referral-person-card" key={p.username||p.created_at+i}>
      <div className="referral-person-top"><span className="referral-person-avatar">{(p.first_name||p.username||'U').slice(0,1).toUpperCase()}</span><div className="referral-person-identity"><b>{p.first_name||'Пользователь Telegram'}</b><span>{p.username?'@'+p.username:'Без username'}</span></div><span className={'referral-person-status '+(p.is_active?'is-active':'')}>{p.is_active?'Активен':'Не активен'}</span></div>
      <div className="referral-person-details"><div><small>РЕГИСТРАЦИЯ</small><b>{new Date(p.created_at).toLocaleDateString('ru-RU')}</b></div><div><small>ОБЪЯВЛЕНИЕ</small><b>{p.published_offer?'Создано':'Не создано'}</b></div><div><small>ОБОРОТ</small><b>{money(Number(p.turnover_rub||0)/90)} USDT</b></div></div>
    </article>)}</div>
    <div className="referral-rules-card"><div className="referral-rules-icon"><ShieldCheck size={19}/></div><div><h3>Как получить статус проверенного мейкера?</h3><p>Пригласи 25 участников. Каждый должен создать хотя бы одно объявление и провести минимум одну завершённую сделку с ненулевым оборотом. Одного нажатия /start недостаточно. Оборот учитывается только по ордерам со статусом «Завершён».</p></div></div>
  </section>

  const renderProfile = () => <section className="page-section clean-profile">
    <div className="profile-hero"><div className="profile-avatar-large">{firstName.slice(0,1).toUpperCase()}</div><div className="profile-identity"><span className="section-kicker">PERSONAL ACCOUNT</span><h1>{firstName}</h1><p className="profile-username">@{authUser?.username||'telegram-user'}</p><p className="profile-user-id">TELEGRAM ID · {userId}</p></div><div className="profile-badges">{(profileStats.verified_maker||referralStats.verified_maker||authUser?.role==='superadmin')&&<button className="verified-maker-icon badge-trigger" title="Проверенный мейкер" aria-label="Проверенный мейкер" onClick={()=>setBadgeInfo('verified')}><VerifiedIcon size={18}/></button>}{['admin','superadmin'].includes(authUser?.role||'')&&<button className="staff-badge staff-admin badge-trigger" onClick={()=>setBadgeInfo('admin')}><AdminIcon/> ADMIN</button>}{authUser?.role==='operator'&&<span className="staff-badge staff-operator">◆ TEAM</span>}</div></div>
    <div className="profile-rank-card"><div><span className="section-kicker">ТВОЙ СТАТУС</span><b>{profileStats.level}</b><small>Репутация участника ZENVEX</small></div><div className="rank-symbol">✦</div></div>
    <div className="profile-kpi-grid"><div><small>ОБОРОТ</small><b>{money(Number(profileStats.turnover_usdt||profileStats.turnover_rub/90))} USDT</b></div><div><small>ЗАВЕРШЕНО</small><b>{profileStats.completed_orders}</b></div><div><small>РЕЙТИНГ</small><b>{profileStats.rating_count?Number(profileStats.rating_average).toFixed(1)+' ★':'—'}</b></div><div><small>ПРИГЛАШЕНО</small><b>{referralCount}</b></div></div>
    <div className="clean-section-head"><div><span className="section-kicker">ACCOUNT & SECURITY</span><h2>Аккаунт и помощь</h2></div></div>
    <div className="profile-menu-list">
      <button onClick={()=>setSupportOpen(!supportOpen)}><span className="profile-menu-icon"><Headphones size={19}/></span><span><b>Поддержка ZENVEX</b><small>Связаться с командой</small></span><ChevronRight size={18}/></button>
      <button onClick={()=>setShowFaq(!showFaq)}><span className="profile-menu-icon"><CircleHelp size={19}/></span><span><b>Частые вопросы</b><small>Ответы о P2P-сделках</small></span><ChevronRight size={18}/></button>
      <button onClick={()=>showNotice('Перед сделкой сверяй имя получателя, реквизиты и сумму. Не сообщай коды и seed-фразы.')}><span className="profile-menu-icon"><ShieldCheck size={19}/></span><span><b>Безопасность</b><small>Правила защиты сделки</small></span><ChevronRight size={18}/></button>
      <button onClick={()=>showNotice('Уведомления приходят через Telegram-бота @ZENVEXagent.')}><span className="profile-menu-icon"><Bell size={19}/></span><span><b>Уведомления</b><small>Настройки Telegram</small></span><ChevronRight size={18}/></button>
    </div>
    <div className="official-bot-card"><span className="section-kicker">OFFICIAL TELEGRAM</span><b>@ZENVEXagent</b><p>Официальный бот и точка входа в Mini App.</p><a href="https://t.me/ZENVEXagent" target="_blank" rel="noreferrer">Открыть бота <ArrowRight size={15}/></a></div>
{showFaq&&<div className="inline-panel faq-panel"><b>Часто задаваемые вопросы</b><details className="faq-item"><summary>Как купить или продать USDT?</summary><p>Открой вкладку «Объявления», выбери направление и объявление. Нажми «Купить» или «Продать», укажи количество в пределах лимитов. После этого ордер появится во вкладке «Ордера».</p></details><details className="faq-item"><summary>Как создать своё объявление?</summary><p>Перейди в «Ордера», выбери «Покупаю USDT» или «Продаю USDT», укажи курс, минимальный и максимальный лимит, доступный объём и условия. Затем нажми «Опубликовать объявление».</p></details><details className="faq-item"><summary>Как удалить или приостановить объявление?</summary><p>Во вкладке «Ордера» найди своё объявление. Можно изменить его статус на «Пауза» или «Закрыть», либо удалить. Удалённое объявление исчезает с рынка, история ордеров сохраняется.</p></details><details className="faq-item"><summary>Приложение само переводит деньги и USDT?</summary><p>Нет. Приложение хранит объявления и ордера, но не принимает платежи, не хранит криптовалюту и не подтверждает поступление средств автоматически. Проверяй расчёт отдельно и не передавай пароли или seed-фразы.</p></details><details className="faq-item"><summary>Что делать, если возник спор?</summary><p>Не подтверждай завершение, если расчёт не проверен. Напиши в поддержку через профиль и приложи номер ордера и описание ситуации. Не отправляй данные карты, коды или секретные фразы.</p></details></div>}{supportOpen&&<div className="inline-panel support-panel"><b>Обращение в поддержку</b><p>Опиши вопрос. Сообщение поступит ответственному сотруднику в Telegram.</p><textarea className="market-input" rows={4} value={supportMessage} onChange={e=>setSupportMessage(e.target.value)} placeholder="Текст обращения"/><button className="primary-button" disabled={supportSending} onClick={sendSupport}>{supportSending?'Отправляем…':'Отправить обращение'}</button></div>}{['admin','superadmin'].includes(authUser?.role||'')&&<div className="inline-panel admin-panel"><b>Управление доступом</b><p>Назначай роли сотрудникам. Выдавай доступ только тем, кому доверяешь.</p><button className="secondary-button" onClick={()=>Promise.all([apiRequest('/api/admin/users'),apiRequest('/api/admin/orders')]).then(([u,o])=>{setAdminUsers(u.users||[]);setAdminOrders(o.orders||[])}).catch(e=>showNotice('Админка: '+e.message))}>Загрузить пользователей и ордера</button><button className="secondary-button" onClick={()=>loadSupportInbox('')}>Открыть поддержку</button><div className="admin-overview"><b>Пользователи: {adminUsers.length}</b><b>Ордеров: {adminOrders.length}</b><b>Оборот по завершённым: {money(adminUsers.reduce((s,u)=>s+Number(u.turnover_usdt||Number(u.turnover_rub||0)/90),0))} USDT</b></div>{adminUsers.map(u=><div className="admin-user admin-user-expanded" key={u.telegram_id}><div className="admin-user-main"><b>{u.first_name||u.telegram_id} {u.role==='admin'||u.role==='superadmin'?<span className="staff-badge staff-admin">◆ ADMIN</span>:u.role==='operator'?<span className="staff-badge staff-operator">◆ TEAM</span>:null} {(u.verified_maker_override||u.effective_verified_maker)&&<button className="verified-maker-badge badge-trigger" onClick={()=>setBadgeInfo('verified')}><VerifiedIcon/></button>}</b><span>{u.username?'@'+u.username+' · ':''}{u.telegram_id}</span><small>Оборот: {money(Number(u.turnover_usdt||Number(u.turnover_rub)/90))} USDT · Завершено: {u.completed_orders}</small><small>Статус: {u.effective_level||u.level_override||'Новичок'} · {u.level_override?'Назначен вручную':'Автоматически'}</small><small>Рефералы: {u.referrals} · Рейтинг: {Number(u.rating_average||0).toFixed(1)} ({u.rating_count})</small></div><div className="admin-user-controls"><select value={u.role} disabled={authUser?.role!=='superadmin'||u.role==='superadmin'} onChange={e=>apiRequest('/api/admin/users/'+u.telegram_id+'/role','POST',{role:e.target.value}).then(()=>{setAdminUsers(prev=>prev.map(x=>x.telegram_id===u.telegram_id?{...x,role:e.target.value}:x));showNotice('Роль обновлена')}).catch(err=>showNotice('Ошибка: '+err.message))}><option value="user">Пользователь</option><option value="operator">Оператор</option><option value="admin">Администратор</option></select><select value={u.level_override||'auto'} disabled={authUser?.role!=='superadmin'} onChange={e=>apiRequest('/api/admin/users/'+u.telegram_id+'/level','POST',{level:e.target.value==='auto'?null:e.target.value}).then(()=>{setAdminUsers(prev=>prev.map(x=>x.telegram_id===u.telegram_id?{...x,level_override:e.target.value==='auto'?null:e.target.value}:x));showNotice('Статус обновлён')}).catch(err=>showNotice('Ошибка статуса: '+err.message))}><option value="auto">Автостатус</option><option value="Новичок">Новичок</option><option value="Опытный">Опытный</option><option value="Эксперт">Эксперт</option><option value="VIP">VIP</option></select><select value={u.verified_maker_override?'verified':'standard'} disabled={authUser?.role!=='superadmin'} onChange={e=>apiRequest('/api/admin/users/'+u.telegram_id+'/verified-maker','POST',{verified_maker:e.target.value==='verified'}).then(()=>{setAdminUsers(prev=>prev.map(x=>x.telegram_id===u.telegram_id?{...x,verified_maker_override:e.target.value==='verified'}:x));showNotice('Статус мейкера обновлён')}).catch(err=>showNotice('Ошибка статуса: '+err.message))}><option value="standard">Без галочки</option><option value="verified">✓ Проверенный мейкер</option></select></div></div>)}<div className="list-heading"><b>Поддержка · входящие</b><span>{supportInbox.length} ДИАЛОГОВ</span></div><div className="support-admin-tools"><input className="market-input" value={supportSearch} onChange={e=>setSupportSearch(e.target.value)} onKeyDown={e=>e.key==='Enter'&&loadSupportInbox()} placeholder="Telegram ID, @username или имя"/><button className="secondary-button" onClick={()=>loadSupportInbox()} disabled={supportAdminLoading}>{supportAdminLoading?'Загрузка…':'Найти'}</button><button className="secondary-button" onClick={()=>loadSupportInbox('')}>Все</button></div><div className="support-inbox-list">{supportInbox.map(c=><button className={'support-conversation '+(supportTarget?.telegram_id===c.telegram_id?'selected':'')} key={c.telegram_id} onClick={()=>openSupportThread(c)}><span><b>{c.first_name||'Пользователь'} {c.username?'· @'+c.username:''}</b><small>ID: {c.telegram_id} · {c.message_count} сообщ.</small><small>{c.last_direction==='in'?'Входящее: ':'Ответ: '}{c.last_message}</small></span><ChevronRight size={16}/></button>)}{supportInbox.length===0&&<div className="empty-state">Загрузи входящие обращения или найди пользователя по ID / username.</div>}</div>{supportTarget&&<div className="support-thread"><div className="support-thread-head"><b>Диалог: {supportTarget.first_name} {supportTarget.username?'@'+supportTarget.username:''}</b><small>ID: {supportTarget.telegram_id}</small></div><div className="support-thread-messages">{supportThread.map(m=><div className={'support-bubble '+(m.direction==='out'?'out':'in')} key={m.id}><small>{m.direction==='out'?'Поддержка':'Пользователь'} · {dateTime(new Date(m.created_at).getTime())}</small><p>{m.message}</p></div>)}</div><textarea className="market-input" rows={3} value={supportReply} onChange={e=>setSupportReply(e.target.value)} placeholder="Напиши ответ пользователю…"/><button className="primary-button" disabled={!supportReply.trim()} onClick={sendSupportReply}>Ответить в Telegram</button><button className="secondary-button" onClick={()=>copy('/reply '+supportTarget.telegram_id+' ','Команду ответа')}>Скопировать команду для бота</button></div>}<div className="list-heading"><b>Последние ордера</b><span>{adminOrders.length}</span></div>{adminOrders.map(o=><div className="admin-order-row" key={o.id}><b>#{o.id} · {money(Number(o.amount))} USDT</b><span>{o.buyer_name||o.buyer_id} → {o.seller_name||o.seller_id}</span><small>{money(Number(o.price))} ₽ · {o.status} · {dateTime(new Date(o.created_at).getTime())}</small><select value={o.status} onChange={e=>apiRequest('/api/orders/'+o.id+'/status','POST',{status:e.target.value}).then(()=>apiRequest('/api/admin/orders')).then(r=>{setAdminOrders(r.orders||[]);showNotice('Статус ордера обновлён')}).catch(err=>showNotice('Ошибка ордера: '+err.message))}><option value="created">Создан</option><option value="accepted">В работе</option><option value="completed">Завершён</option><option value="cancelled">Отменён</option><option value="disputed">Спор</option></select></div>)}</div>}<div className="disclaimer-card"><LogOut size={18}/><p>Не вводи seed-фразы, пароли, данные банковских карт или другую платёжную информацию.</p></div></section>

  return <main className="app-shell"><div className="ambient ambient-one"/><div className="ambient ambient-two"/><header className="topbar"><button className="brand brand-button" onClick={()=>setTab('Обмен')}><BrandMark variant={brandVariant} className="brand-logo-mark" size={44}/><span className="brand-wordmark"><b>ZENVEX</b><small>CRYPTO EXCHANGE</small></span></button><div className="top-actions"><span className="demo-pill"><span/> ONLINE</span><button className="icon-button" aria-label="Уведомления" onClick={()=>showNotice('Новых уведомлений нет')}><Bell size={18}/></button></div></header>
    {tab==='Обмен'&&renderExchange()}{tab==='Ордера'&&renderOrders()}{tab==='Объявления'&&renderMarket()}{tab==='Рефералы'&&renderReferrals()}{tab==='Профиль'&&renderProfile()}
    <footer className="footer-note">ZENVEX <span>•</span> USDT / RUB</footer>
    <nav className="bottom-nav" aria-label="Основная навигация">{navItems.map(({label,icon:Icon})=><button key={label} className={tab===label?'active':''} aria-current={tab===label?'page':undefined} onClick={()=>{setTab(label);setShowFaq(false)}}><Icon size={19}/><span>{label==='Объявления'?'P2P':label}</span></button>)}</nav>


    {orderOffer&&<div className="zenvex-modal-backdrop order-amount-backdrop" onClick={()=>setOrderOffer(null)}><section className="zenvex-order-amount-modal" onClick={e=>e.stopPropagation()}>
      <button className="zenvex-modal-close" onClick={()=>setOrderOffer(null)} aria-label="Закрыть"><X size={18}/></button>
      <span className="section-kicker">ZENVEX · P2P ORDER</span><h2>{orderOffer.side==='sell'?'Купить USDT':'Продать USDT'}</h2><p className="order-amount-subtitle">Предложение от @{orderOffer.owner_username||'telegram_user'}</p>
      <div className="order-amount-rate"><span>Курс за 1 USDT</span><b>{money(Number(orderOffer.price),2)} RUB</b></div>
      <label className="order-amount-label">Сумма в RUB</label><input className="market-input order-rub-input" value={orderRubAmount} onChange={e=>setOrderRubAmount(e.target.value)} inputMode="decimal" placeholder="Введи сумму в рублях"/>
      <div className="order-amount-conversion"><span>Ты получишь / передашь</span><b>{Number(orderRubAmount.replace(',','.'))>0?money(Number((Number(orderRubAmount.replace(',','.'))/Number(orderOffer.price)).toFixed(6)),4)+' USDT':'— USDT'}</b></div>
      <p className="order-amount-limits">Лимиты: {money(Number(orderOffer.min_amount)*Number(orderOffer.price),0)} – {money(Math.min(Number(orderOffer.max_amount),Number(orderOffer.available_amount))*Number(orderOffer.price),0)} RUB · доступно {money(Number(orderOffer.available_amount),4)} USDT</p>
      <button className="primary-button" disabled={orderSubmitting||!orderRubAmount.trim()} onClick={submitServerOrder}>{orderSubmitting?'Создаём ордер…':'Создать ордер'} <ArrowRight size={16}/></button>
      <p className="order-detail-disclaimer">Создание ордера не означает оплату. Сумма и статус будут видны в карточке сделки.</p>
    </section></div>}
    {selectedOrder&&<div className="zenvex-modal-backdrop order-detail-backdrop" onClick={()=>setSelectedOrder(null)}><section className="zenvex-order-detail" onClick={e=>e.stopPropagation()}>
      <div className="order-detail-header"><div><span className="section-kicker">ZENVEX · P2P ORDER</span><h2>Ордер №{selectedOrder.id}</h2><small>USDT / RUB · {selectedOrder.status==='created'?'Ожидает принятия':selectedOrder.status==='accepted'?'Ожидает оплаты':selectedOrder.status==='paid'?'Оплата отмечена':selectedOrder.status==='completed'?'Завершён':selectedOrder.status==='cancelled'?'Отменён':'Апелляция'}</small></div><button className="zenvex-modal-close" onClick={()=>setSelectedOrder(null)} aria-label="Закрыть"><X size={18}/></button></div>
      <div className="order-detail-summary"><div><small>Сумма RUB</small><b>{money(Number(selectedOrder.amount)*Number(selectedOrder.price))} RUB</b></div><div><small>Курс</small><b>{money(Number(selectedOrder.price))} RUB</b></div><div><small>Количество</small><b>{money(Number(selectedOrder.amount),4)} USDT</b></div></div>
      <div className="order-detail-participants"><span>Контрагент</span><b>@{(selectedOrder.buyer_id===authUser?.id?selectedOrder.seller_username:selectedOrder.buyer_username)||'telegram_user'}</b></div>
      <div className="order-detail-timeline"><b>Статус сделки</b><p>{selectedOrder.status==='created'?'Ордер создан. Продавец должен принять заявку.':selectedOrder.status==='accepted'?'Ордер принят. Покупатель может отметить отправку оплаты.':selectedOrder.status==='paid'?'Покупатель отметил оплату. Продавец должен проверить поступление средств.':selectedOrder.status==='completed'?'Сделка отмечена завершённой обеими сторонами.':selectedOrder.status==='cancelled'?'Ордер отменён.':'Открыта апелляция. Дождись ответа команды поддержки.'}</p></div>
      <div className="order-detail-actions">
        {selectedOrder.status==='created'&&selectedOrder.seller_id===authUser?.id&&<button className="order-action-primary" disabled={orderActionBusy} onClick={()=>performOrderAction('accept')}>Принять ордер</button>}
        {selectedOrder.status==='accepted'&&selectedOrder.buyer_id===authUser?.id&&<button className="order-action-primary" disabled={orderActionBusy} onClick={()=>performOrderAction('mark_paid')}>Я отправил оплату</button>}
        {selectedOrder.status==='paid'&&selectedOrder.seller_id===authUser?.id&&<button className="order-action-primary" disabled={orderActionBusy} onClick={()=>performOrderAction('complete')}>Подтвердить получение RUB</button>}
        {['created','accepted'].includes(selectedOrder.status)&&<button className="order-action-danger" disabled={orderActionBusy} onClick={()=>performOrderAction('cancel')}>Отменить ордер</button>}
        {['created','accepted','paid'].includes(selectedOrder.status)&&<button className="order-action-quiet" disabled={orderActionBusy} onClick={()=>performOrderAction('appeal')}>Подать апелляцию</button>}{selectedOrder.status==='disputed'&&['operator','admin','superadmin'].includes(authUser?.role||'')&&<><button className="order-action-primary" onClick={()=>{void updateOrderStatus(selectedOrder.id,'accepted');setSelectedOrder(prev=>prev?{...prev,status:'accepted'}:prev)}}>Вернуть в работу</button><button className="order-action-danger" onClick={()=>{void updateOrderStatus(selectedOrder.id,'completed');setSelectedOrder(prev=>prev?{...prev,status:'completed'}:prev)}}>Закрыть апелляцию</button></>}
      </div>
      <div className="order-detail-chat"><div className="order-chat-heading"><b>Чат сделки</b><span>Только участники ордера</span></div><div className="order-chat-messages">{orderMessages.length===0?<div className="order-chat-empty">Сообщений пока нет. Напиши контрагенту здесь.</div>:orderMessages.map(m=><div className={'order-chat-message '+(m.sender_id===authUser?.id?'mine':'theirs')} key={m.id}><small>{m.sender_id===authUser?.id?'Вы':'@'+(m.sender_username||'telegram_user')} · {dateTime(new Date(m.created_at).getTime())}</small><p>{m.message}</p></div>)}</div><div className="order-chat-compose"><input value={orderMessageDraft} onChange={e=>setOrderMessageDraft(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();void sendOrderMessage()}}} maxLength={2000} placeholder="Сообщение контрагенту…"/><button onClick={()=>void sendOrderMessage()} disabled={orderChatSending||!orderMessageDraft.trim()}><ArrowRight size={18}/></button></div></div>
      <p className="order-detail-disclaimer">Важно: это демо-платформа. Отметки оплаты и завершения сохраняют статус ордера, но приложение не проверяет банковское поступление и не переводит USDT автоматически.</p>
    </section></div>}
    {publicProfile&&<div className="zenvex-modal-backdrop" onClick={()=>setPublicProfile(null)}><section className="zenvex-profile-modal" onClick={e=>e.stopPropagation()}><button className="zenvex-modal-close" onClick={()=>setPublicProfile(null)} aria-label="Закрыть"><X size={18}/></button>{publicProfile.loading||profileLoading?<div className="empty-state">Загружаем профиль…</div>:publicProfile.error?<div className="empty-state">{publicProfile.error}</div>:<><div className="public-profile-head"><div className="profile-avatar-large">{(publicProfile.first_name||'U').slice(0,1).toUpperCase()}</div><div><span className="section-kicker">ZENVEX MEMBER</span><h2>{publicProfile.first_name||'Участник'}</h2><p>{publicProfile.username?'@'+publicProfile.username:'Участник Telegram'}</p></div></div><div className="profile-badges public-profile-badges">{publicProfile.verified_maker&&<button className="verified-maker-icon badge-trigger" title="Проверенный мейкер" aria-label="Проверенный мейкер" onClick={()=>setBadgeInfo('verified')}><VerifiedIcon size={18}/></button>}{['admin','superadmin'].includes(publicProfile.role)&&<button className="staff-badge staff-admin badge-trigger" onClick={()=>setBadgeInfo('admin')}><AdminIcon/> ADMIN</button>}{publicProfile.role==='operator'&&<span className="staff-badge staff-operator">◆ TEAM</span>}</div><div className="profile-rank-card"><div><span className="section-kicker">СТАТУС УЧАСТНИКА</span><b>{publicProfile.level}</b></div></div><div className="profile-kpi-grid"><div><small>ОБОРОТ</small><b>{money(Number(publicProfile.turnover_usdt||0))} USDT</b></div><div><small>ЗАВЕРШЕНО</small><b>{publicProfile.completed_orders}</b></div><div><small>РЕЙТИНГ</small><b>{publicProfile.rating_count?Number(publicProfile.rating_average).toFixed(1)+' ★':'—'}</b></div><div><small>АКТИВНЫЕ ПАРТНЁРЫ</small><b>{publicProfile.active_referrals}</b></div></div><div className="public-profile-footer">Участник ZENVEX · профиль открыт из P2P-сделки</div></>}</section></div>}
    {badgeInfo&&<div className="zenvex-modal-backdrop badge-modal-backdrop" onClick={()=>setBadgeInfo(null)}><section className="zenvex-badge-modal" onClick={e=>e.stopPropagation()}><button className="zenvex-modal-close" onClick={()=>setBadgeInfo(null)} aria-label="Закрыть"><X size={18}/></button><div className={'badge-modal-icon '+(badgeInfo==='verified'?'verified':'admin')}>{badgeInfo==='verified'?<VerifiedIcon size={34}/>:<AdminIcon size={34}/>}</div><span className="section-kicker">ZENVEX ACCOUNT BADGE</span><h2>{badgeInfo==='verified'?'Проверенный мейкер':'Администратор ZENVEX'}</h2><p>{badgeInfo==='verified'?'Подтверждённый активный участник партнёрской программы. Значок выдаётся автоматически, когда 25 приглашённых участников создали объявления и провели хотя бы по одной завершённой сделке с ненулевым оборотом.':'Сотрудник команды ZENVEX с административными правами. Может выполнять разрешённые действия по управлению ордерами и поддержке. Значок не означает, что пользователь является контрагентом или гарантом оплаты.'}</p><button className="secondary-button" onClick={()=>setBadgeInfo(null)}>Понятно</button></section></div>}
    {notice&&<div className="toast-panel" role="status"><Check size={15}/>{notice}</div>}
  </main>
}
export default App
