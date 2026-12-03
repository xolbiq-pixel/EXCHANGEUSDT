import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowDownToLine, ArrowUpFromLine, ArrowDownUp, ArrowRight, Bell, BookUser, Check, ChevronRight, CircleHelp, ClipboardList, Copy, Headphones, Home, LogOut, Plus, ShieldCheck, Users, Wallet, X } from 'lucide-react'

declare global {
  interface Window {
    Telegram?: { WebApp?: { ready: () => void; expand: () => void; setHeaderColor?: (color: string) => void; setBackgroundColor?: (color: string) => void; initDataUnsafe?: { user?: { id?: number; first_name?: string; username?: string } } } }
  }
}

type Tab = 'Обмен' | 'Ордера' | 'Объявления' | 'Рефералы' | 'Профиль'
type AuthUser = { id: string; first_name: string; username?: string | null; role?: string }
type Offer = { id: number; created_at?: string; owner_id: string; owner_name: string; owner_username?: string | null; owner_total_orders?: number; owner_completed_orders?: number; owner_completion_rate?: number; owner_rating?: number; owner_role?: string; side: 'buy' | 'sell'; price: string; min_amount: string; max_amount: string; available_amount: string; payment_methods: string[]; terms: string; status?: string; verified_maker?: boolean }
type OrderMessage = {id:number;sender_id:string;sender_username?:string|null;message:string;created_at:string}
type ServerOrder = { id: number; offer_id: number; buyer_id: string; seller_id: string; amount: string; price: string; status: string; created_at: string; escrow_status?:string; escrow_amount?:string; counterparty_id: string; counterparty_name?: string; counterparty_role?: string; counterparty_verified_maker?: boolean; rated_by_me?: boolean; cancel_requested_by?: string | null; cancel_requested_at?: string | null; cancel_request_expires_at?: string | null; appeal_opened_by?: string | null; appeal_previous_status?: string | null; buyer_name?: string; seller_name?: string; buyer_username?: string; seller_username?: string; buyer_role?: string; seller_role?: string; buyer_verified_maker?: boolean; seller_verified_maker?: boolean }
type ReferralPerson = { first_name: string; username?: string | null; created_at: string; published_offer?: boolean; turnover_rub?: string | number; is_active?: boolean }
type SupportConversation = {telegram_id:string;first_name:string;username?:string|null;last_message:string;last_direction:'in'|'out';last_at:string;message_count:number}
type SupportMessage = {id:number;direction:'in'|'out';message:string;created_at:string}
type ReviewItem = {id:number;order_id:number;score:number;comment:string;created_at:string;rater_name:string;rater_username?:string|null;is_anonymous?:boolean;rater_id?:string}
type AdminUser = { telegram_id: string; uid:number; first_name: string; username?: string | null; role: string; level_override?: string | null; created_at: string; turnover_rub: string; turnover_usdt?: string; completed_orders: number; referrals: number; rating_average: string; rating_count: number; verified_maker_override?: boolean; effective_verified_maker?: boolean; active_referrals?: number; effective_level?: string }
const API_URL = 'https://ex24-telegram-api.onrender.com'

const navItems: { label: Tab; icon: typeof Home }[] = [
  { label: 'Обмен', icon: Home }, { label: 'Ордера', icon: ClipboardList }, { label: 'Объявления', icon: ArrowDownUp }, { label: 'Рефералы', icon: Users }, { label: 'Профиль', icon: Wallet },
]
const money = (n: number, digits = 2) => n.toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: digits })
const dateTime = (n: number) => new Date(n).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
const VerifiedIcon = ({size=18}:{size?:number}) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 1.8 14.2 3.1 16.8 3 18 5.3 20.3 6.5 20.2 9.1 21.5 11.3 20.2 13.5 20.3 16.1 18 17.3 16.8 19.6 14.2 19.5 12 20.8 9.8 19.5 7.2 19.6 6 17.3 3.7 16.1 3.8 13.5 2.5 11.3 3.8 9.1 3.7 6.5 6 5.3 7.2 3 9.8 3.1 12 1.8Z" fill="#168BFF"/><path d="m7.4 11.5 3.1 3.1 6.2-6.2" stroke="#fff" strokeWidth="2.15" strokeLinecap="round" strokeLinejoin="round"/></svg>
const AdminIcon = ({size=15}:{size?:number}) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 2.8 21.2 12 12 21.2 2.8 12 12 2.8Z" stroke="currentColor" strokeWidth="1.7"/><path d="m12 6.8 5.2 5.2-5.2 5.2L6.8 12 12 6.8Z" fill="currentColor" opacity=".9"/></svg>
const BrandMark = ({variant=0,className="",size=64}:{variant?:number;className?:string;size?:number}) => <img className={className+" brand-mark-svg brand-mark-v"+variant} width={size} height={size} src="/zenvex-mark.svg?v=11" alt="ZENVEX" draggable={false}/> 

function App() {
  useEffect(() => {
    const tg = window.Telegram?.WebApp
    tg?.ready(); tg?.expand(); tg?.setHeaderColor?.('#061329'); tg?.setBackgroundColor?.('#061329')
  }, [])

  const [authUser, setAuthUser] = useState<AuthUser | null>(null)
  const [authStatus, setAuthStatus] = useState<'checking' | 'verified' | 'failed'>('checking')
  const [authError, setAuthError] = useState('')
  const [tab, setTab] = useState<Tab>('Обмен')
  const [notice, setNotice] = useState('')
  const noticeTimer = useRef<number | null>(null)
  const [walletAction, setWalletAction] = useState<'deposit'|'withdraw'|'transfer'|null>(null)
  const [walletBalance,setWalletBalance]=useState(0)
  const [walletLedgerMode,setWalletLedgerMode]=useState(false)
  const [walletInOrders,setWalletInOrders]=useState(0)
  const [walletTotalBalance,setWalletTotalBalance]=useState(0)
  const [walletAmount,setWalletAmount]=useState('')
  const [walletDestination,setWalletDestination]=useState('')
  const [walletUid,setWalletUid]=useState<number|null>(null)
  const [walletTransferUid,setWalletTransferUid]=useState('')
  const [walletTransferRequestId,setWalletTransferRequestId]=useState('')
  const [walletBusy,setWalletBusy]=useState(false)
  const [walletInputFocused,setWalletInputFocused]=useState(false)
  const [walletContacts,setWalletContacts]=useState<{uid:number;first_name:string;created_at?:string}[]>([])
  const [walletContactsOpen,setWalletContactsOpen]=useState(false)
  const [walletContactsLoading,setWalletContactsLoading]=useState(false)
  const [walletContactSaving,setWalletContactSaving]=useState(false)
  const [tronLegacyAddress,setTronLegacyAddress]=useState(false)
  const [tronDepositSaved,setTronDepositSaved]=useState<any>(null)
  const [tronDeposits,setTronDeposits]=useState<any[]>([])
  const [tronDepositLoading,setTronDepositLoading]=useState(false)
  const [tronDepositScanning,setTronDepositScanning]=useState(false)
  const brandVariant = 8
  const [showFaq, setShowFaq] = useState(false)
  const [profileStats, setProfileStats] = useState({turnover_rub:0,turnover_usdt:0,completed_orders:0,referrals:0,active_referrals:0,level:'Новичок',rating_average:0,rating_count:0,role:'user',verified_maker:false})
  const [ownTurnoverOpen,setOwnTurnoverOpen]=useState(false)
  const [ownTurnoverPeriod,setOwnTurnoverPeriod]=useState(7)
  const [ownTurnoverPoints,setOwnTurnoverPoints]=useState<any[]>([])
  const [ownTurnoverLoading,setOwnTurnoverLoading]=useState(false)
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
  const [adminAppealBusy,setAdminAppealBusy]=useState<number|null>(null)
  const [ownReviewsOpen,setOwnReviewsOpen]=useState(false)
  const [ownReviews,setOwnReviews]=useState<ReviewItem[]>([])
  const [ownReviewsLoading,setOwnReviewsLoading]=useState(false)
  const [adminReviewUserId,setAdminReviewUserId]=useState('')
  const [adminReviewUser,setAdminReviewUser]=useState<{telegram_id:string;first_name:string;username?:string|null}|null>(null)
  const [adminReviews,setAdminReviews]=useState<ReviewItem[]>([])
  const [adminReviewsLoading,setAdminReviewsLoading]=useState(false)
  const [adminReviewDeleting,setAdminReviewDeleting]=useState<number|null>(null)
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
  const [offerManagerTab, setOfferManagerTab] = useState<'market'|'open'>('market')
  const [orderOffer,setOrderOffer] = useState<Offer|null>(null)
  const [selectedOrder,setSelectedOrder] = useState<ServerOrder|null>(null)
  const [,setOrderDetailsExpanded]=useState(false)
  const [startOrderHandled,setStartOrderHandled] = useState(false)
  const [ratingOrder,setRatingOrder] = useState<ServerOrder|null>(null)
  const [ratingScore,setRatingScore] = useState(5)
  const [ratingComment,setRatingComment] = useState('')
  const [ratingAnonymous,setRatingAnonymous] = useState(false)
  const [ratingBusy,setRatingBusy] = useState(false)
  const openRatingModal=(order:ServerOrder)=>{setRatingScore(5);setRatingComment('');setRatingOrder(order)}
  const [orderMessages,setOrderMessages] = useState<OrderMessage[]>([])
  const [orderMessageDraft,setOrderMessageDraft] = useState('')
  const [orderChatSending,setOrderChatSending] = useState(false)
  const [orderActionBusy,setOrderActionBusy] = useState(false)
  const [orderClockNow,setOrderClockNow] = useState(Date.now())
  const [marketAmountFilter,setMarketAmountFilter] = useState('')
  const [marketSort,setMarketSort] = useState<'price'|'orders'>('price')
  const [orderRubAmount,setOrderRubAmount] = useState('')
  const [orderSubmitting,setOrderSubmitting] = useState(false)
  const [marketLoading, setMarketLoading] = useState(false)
  const [supportOpen, setSupportOpen] = useState(false)
  const [supportMessage, setSupportMessage] = useState('')
  const [supportSending, setSupportSending] = useState(false)
  const [authRetry, setAuthRetry] = useState(0)
  const [publicProfile,setPublicProfile] = useState<any>(null)
  const [publicProfilePeriod,setPublicProfilePeriod]=useState(7)
  const [publicProfileTurnover,setPublicProfileTurnover]=useState<any[]>([])
  const [publicProfileTurnoverLoading,setPublicProfileTurnoverLoading]=useState(false)
  const [profileLoading,setProfileLoading] = useState(false)
  const [badgeInfo,setBadgeInfo] = useState<'verified'|'admin'|'team'|null>(null)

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
    if (authStatus !== 'verified' || !['Ордера','Объявления'].includes(tab)) return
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
    const timer=window.setInterval(refresh,10000)
    return()=>{alive=false;window.clearInterval(timer)}
  },[authStatus])
  const refreshWallet=async()=>{try{const w=await apiRequest('/api/wallet');setWalletLedgerMode(!!w.ledger_mode);setWalletBalance(Number(w.available_balance??w.balance??0));setWalletInOrders(Number(w.in_orders||0));setWalletTotalBalance(Number(w.total_balance??w.balance??0));setWalletUid(Number(w.uid||0)||null)}catch(e:any){showNotice('Кошелёк: '+(e.message||'ошибка API'))}}
  const loadTronDeposit=async()=>{setTronDepositLoading(true);try{const r=await apiRequest('/api/wallet/deposit-address');setTronDepositSaved(r.address||null);setTronLegacyAddress(!!r.legacy_address_present);setTronDeposits(r.deposits||[])}catch(e:any){showNotice('TRON-депозит: '+(e.message||'ошибка загрузки'))}finally{setTronDepositLoading(false)}}
  const saveTronDeposit=async()=>{setTronDepositLoading(true);try{await apiRequest('/api/wallet/deposit-address','POST',{});await loadTronDeposit();showNotice('Индивидуальный TRON-адрес создан и закреплён за твоим UID')}catch(e:any){const code=String(e?.message||'');showNotice(code==='LEGACY_DEPOSIT_ADDRESS'?'Старый адрес требует безопасной миграции. Обратись в поддержку.':(code==='TURNKEY_NOT_CONFIGURED'||code==='TURNKEY_WALLET_ID_NOT_CONFIGURED')?'Turnkey ещё не подключён к серверу.':'Не удалось создать TRON-адрес: '+code)}finally{setTronDepositLoading(false)}}
  const scanTronDeposits=async()=>{setTronDepositScanning(true);try{const r=await apiRequest('/api/wallet/deposit-address/scan','POST',{});setTronDeposits(r.deposits||[]);await refreshWallet();showNotice(Number(r.identity_unresolved||0)>0?'Проверка завершена. Переводы без надёжного event ID не зачислены: '+Number(r.identity_unresolved)+'.':'Проверка завершена. Новых подтверждённых переводов: '+Number(r.detected_new||0)+'. Автоматически зачислено: '+Number(r.credited||0)+'.')}catch(e:any){const code=String(e?.message||'');showNotice(code==='SCAN_TOO_SOON'?'Подожди 15 секунд перед следующей проверкой':code==='TRONGRID_UNAVAILABLE'?'Сеть TRON временно не отвечает. Попробуй позже.':'Не удалось проверить сеть: '+code)}finally{setTronDepositScanning(false)}}
  const loadWalletContacts=async()=>{
    setWalletContactsLoading(true)
    try{const r=await apiRequest('/api/wallet/contacts');setWalletContacts(r.contacts||[])}
    catch(e:any){showNotice('Не удалось открыть адресную книгу: '+(e.message||'ошибка'))}
    finally{setWalletContactsLoading(false)}
  }
  const saveWalletContact=async()=>{
    const uid=Number(walletTransferUid.trim())
    if(!Number.isSafeInteger(uid)||uid<1){showNotice('Сначала введи UID получателя');return}
    setWalletContactSaving(true)
    try{await apiRequest('/api/wallet/contacts','POST',{uid});await loadWalletContacts();showNotice('UID '+uid+' добавлен в доверенные')}
    catch(e:any){showNotice(e.message==='RECIPIENT_NOT_FOUND'?'Такой UID не найден в ZENVEX':e.message==='SELF_CONTACT'?'Нельзя добавить свой UID':'Не удалось сохранить UID: '+(e.message||'ошибка'))}
    finally{setWalletContactSaving(false)}
  }
  const removeWalletContact=async(uid:number)=>{
    try{await apiRequest('/api/wallet/contacts/'+uid,'DELETE');setWalletContacts(list=>list.filter(c=>c.uid!==uid));showNotice('UID удалён из адресной книги')}
    catch(e:any){showNotice('Не удалось удалить UID: '+(e.message||'ошибка'))}
  }
  useEffect(()=>{if(authStatus==='verified')void refreshWallet()},[authStatus])
  useEffect(()=>{if(authStatus!=='verified')return;const timer=window.setInterval(()=>{if(document.visibilityState==='visible')void refreshWallet()},7000);return()=>window.clearInterval(timer)},[authStatus])
  const submitWalletTestAction=async()=>{
    const amount=Number(walletAmount.trim().replace(/\s/g,'').replace(',','.'))
    if(!Number.isFinite(amount)||amount<=0){showNotice('Введи корректную сумму USDT');return}
    const targetUid=Number(walletTransferUid.trim())
    if(walletAction==='withdraw'&&!walletDestination.trim()){showNotice('Укажи тестовый адрес-получатель');return}
    if(walletAction==='transfer'&&(!Number.isSafeInteger(targetUid)||targetUid<1)){showNotice('Введи UID получателя из его профиля, не Telegram ID');return}
    if(walletAction==='transfer'&&walletUid!==null&&targetUid===walletUid){showNotice('Это твой UID. Укажи UID другого пользователя.');return}
    if(walletAction==='transfer'&&amount>walletBalance){showNotice('Недостаточно доступных USDT');return}
    const action=walletAction
    if(document.activeElement instanceof HTMLElement)document.activeElement.blur()
    setWalletInputFocused(false)
    setWalletBusy(true)
    showNotice(action==='transfer'?'Проверяем UID и отправляем перевод…':'Выполняем операцию…')
    try{
      const transferId=action==='transfer'&&walletLedgerMode?(walletTransferRequestId||crypto.randomUUID().replace(/-/g,'')):''
      if(action==='transfer'&&walletLedgerMode&&!walletTransferRequestId)setWalletTransferRequestId(transferId)
      const endpoint=action==='deposit'?'/api/wallet/test-credit':action==='withdraw'?'/api/wallet/test-withdraw':walletLedgerMode?'/api/wallet/ledger/transfer':'/api/wallet/transfer'
      const body=action==='deposit'?{amount}:action==='withdraw'?{amount,destination:walletDestination.trim()}:walletLedgerMode?{amount:String(walletAmount).trim().replace(',','.'),uid:targetUid,transfer_id:transferId}:{amount,uid:targetUid}
      const r=await apiRequest(endpoint,'POST',body)
      if(typeof r.balance!=='undefined')setWalletBalance(Number(r.balance))
      setWalletAmount('');setWalletDestination('');setWalletTransferUid('');setWalletTransferRequestId('')
      setWalletAction(null)
      await refreshWallet()
      showNotice(action==='deposit'?'Тестовый баланс пополнен':action==='withdraw'?'Тестовое списание выполнено':'Успешно отправлено '+amount.toFixed(6).replace(/0+$/,'').replace(/\\.$/,'')+' USDT на UID '+targetUid)
    }catch(e:any){
      const code=String(e?.message||'')
      const messages:Record<string,string>={
        RECIPIENT_NOT_FOUND:'Такой UID не найден. Проверь UID в профиле получателя.',
        SELF_TRANSFER:'Нельзя переводить самому себе.',
        INSUFFICIENT_TEST_BALANCE:'Недостаточно доступных USDT для перевода.',
        INSUFFICIENT_AVAILABLE_BALANCE:'Недостаточно доступных USDT для перевода.',
        INVALID_LEDGER_TRANSFER:'Проверь сумму и UID получателя.',
        TRANSFER_IDEMPOTENCY_CONFLICT:'Этот перевод уже обрабатывается. Обнови кошелёк и проверь историю.',
        INVALID_TRANSFER:'Проверь UID и сумму перевода.',
        DATABASE_NOT_CONFIGURED:'База данных временно недоступна.',
        INTERNAL_ERROR:'Ошибка сервера. Средства не были переведены.'
      }
      showNotice('Перевод не выполнен: '+(messages[code]||code||'неизвестная ошибка'))
    }finally{setWalletBusy(false)}
  }
  const submitOrderRating=async()=>{
    if(!ratingOrder||ratingBusy)return
    setRatingBusy(true)
    try{
      await apiRequest('/api/orders/'+ratingOrder.id+'/rating','POST',{score:ratingScore,comment:ratingComment.trim(),anonymous:ratingAnonymous})
      const orders=await apiRequest('/api/orders')
      setServerOrders(orders.orders||[])
      if(selectedOrder?.id===ratingOrder.id)setSelectedOrder((orders.orders||[]).find((o:ServerOrder)=>o.id===ratingOrder.id)||selectedOrder)
      setRatingOrder(null);setRatingComment('');setRatingScore(5);setRatingAnonymous(false)
      showNotice('Отзыв опубликован. Спасибо!')
    }catch(e:any){showNotice(e.message==='ALREADY_RATED'?'Ты уже оставил отзыв по этому ордеру.':'Не удалось отправить отзыв: '+(e.message||'ошибка'))}
    finally{setRatingBusy(false)}
  }
  const loadOwnTurnover=async(days:number)=>{
    setOwnTurnoverPeriod(days);setOwnTurnoverLoading(true)
    try{if(!authUser?.id)throw new Error('Профиль ещё не загружен');const r=await apiRequest('/api/profile/turnover?days='+days);setOwnTurnoverPoints(r.points||[])}
    catch(e:any){setOwnTurnoverPoints([]);showNotice('Не удалось загрузить график: '+(e.message||'ошибка'))}
    finally{setOwnTurnoverLoading(false)}
  }
  const openOwnReviews=async()=>{
    setOwnReviewsOpen(true);setOwnReviewsLoading(true)
    try{const r=await apiRequest('/api/profile/reviews');setOwnReviews(r.reviews||[]);setProfileStats(prev=>({...prev,rating_average:Number(r.rating_average||0),rating_count:Number(r.rating_count||0)}))}
    catch(e:any){showNotice('Не удалось загрузить отзывы: '+(e.message||'ошибка'))}
    finally{setOwnReviewsLoading(false)}
  }
  const loadAdminReviews=async(id=adminReviewUserId)=>{
    if(!id)return
    setAdminReviewsLoading(true)
    try{const r=await apiRequest('/api/admin/users/'+encodeURIComponent(id)+'/reviews');setAdminReviewUser(r.user);setAdminReviews(r.reviews||[]);setAdminReviewUserId(id)}
    catch(e:any){showNotice('Отзывы не загрузились: '+(e.message||'ошибка'))}
    finally{setAdminReviewsLoading(false)}
  }
  const deleteAdminReview=async(review:ReviewItem)=>{
    if(adminReviewDeleting!==null)return
    if(!window.confirm('Удалить отзыв по ордеру №'+review.order_id+'? Он исчезнет из рейтинга пользователя.'))return
    setAdminReviewDeleting(review.id)
    try{
      const removed=await apiRequest('/api/admin/reviews/'+review.id,'DELETE')
      const remaining=adminReviews.filter(r=>r.id!==review.id)
      setAdminReviews(remaining)
      const avg=Number(removed.rating_average||0),count=Number(removed.rating_count||0)
      setAdminUsers(prev=>prev.map(u=>u.telegram_id===adminReviewUserId?{...u,rating_average:avg.toFixed(2),rating_count:count}:u))
      if(adminReviewUserId===authUser?.id){setOwnReviews(prev=>prev.filter(r=>r.id!==review.id));setProfileStats(prev=>({...prev,rating_average:avg,rating_count:count}))}
      showNotice('Отзыв удалён из рейтинга')
    }catch(e:any){showNotice('Не удалось удалить отзыв: '+(e.message||'ошибка'))}
    finally{setAdminReviewDeleting(null)}
  }
  const loadPublicProfileTurnover=async(id:string,days:number)=>{
    setPublicProfileTurnoverLoading(true)
    try{const r=await apiRequest('/api/users/'+encodeURIComponent(id)+'/turnover?days='+days);setPublicProfileTurnover(r.points||[])}
    catch(e:any){setPublicProfileTurnover([]);showNotice('График оборота: '+(e.message||'ошибка загрузки'))}
    finally{setPublicProfileTurnoverLoading(false)}
  }
  const openPublicProfile=async(id?:string)=>{
    if(!id)return
    setPublicProfilePeriod(7);setPublicProfileTurnover([])
    setProfileLoading(true);setPublicProfile({loading:true,telegram_id:id})
    try{
      const [r,h]=await Promise.all([apiRequest('/api/users/'+encodeURIComponent(id)+'/profile'),apiRequest('/api/users/'+encodeURIComponent(id)+'/turnover?days=7')])
      setPublicProfile(r.profile);setPublicProfileTurnover(h.points||[])
    }catch(e:any){setPublicProfile({error:e.message||'Не удалось загрузить профиль',telegram_id:id})}
    finally{setProfileLoading(false)}
  }
  const openOrder = async (order:ServerOrder) => {
    setTab('Ордера')
    setSelectedOrder(order); setOrderDetailsExpanded(false); setOrderMessages([]); setOrderMessageDraft('')
    try { const r=await apiRequest('/api/orders/'+order.id+'/messages'); setOrderMessages(r.messages||[]) }
    catch(e:any) { showNotice('Ордер открыт, чат временно недоступен: '+e.message) }
  }
  useEffect(()=>{
    if(authStatus!=='verified'||startOrderHandled)return
    const webApp=window.Telegram?.WebApp as any
    const startParam=webApp?.initDataUnsafe?.start_param||''
    const queryOrderId=new URLSearchParams(window.location.search).get('order_id')||''
    const match=String(startParam).match(/^order_(\d+)$/)
    const queryMatch=String(queryOrderId).match(/^(\d+)$/)
    const orderId=match?Number(match[1]):queryMatch?Number(queryMatch[1]):0
    if(!orderId)return
    setStartOrderHandled(true)
    void (async()=>{
      try{
        const result=await apiRequest('/api/orders/'+orderId)
        if(!result.order){showNotice('Ордер не найден или у тебя нет доступа к этой сделке');return}
        setOrderFilter('open')
        await openOrder(result.order as ServerOrder)
      }catch(e:any){showNotice('Не удалось открыть ордер: '+(e.message||'ошибка загрузки'))}
    })()
  },[authStatus,startOrderHandled])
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
  const performOrderAction = async (action:'accept'|'mark_paid'|'complete'|'cancel'|'cancel_request'|'cancel_approve'|'cancel_reject'|'appeal'|'appeal_close') => {
    if(!selectedOrder || orderActionBusy) return
    const prompts:Record<string,string>={accept:'Принять этот P2P-ордер?',mark_paid:'Подтверждаешь, что отправил оплату продавцу?',complete:'Подтверждаешь получение оплаты от покупателя и завершение сделки?',cancel:'Отменить этот ордер?',cancel_request:'Отправить контрагенту запрос на отмену? У него будет 24 часа на ответ.',cancel_approve:'Подтвердить отмену ордера?',cancel_reject:'Отклонить запрос? Сделка продолжится.',appeal:'Открыть апелляцию по этому ордеру?',appeal_close:'Закрыть свою апелляцию и вернуть ордер к прежнему этапу? Резерв USDT останется замороженным.'}
    if(!window.confirm(prompts[action])) return
    setOrderActionBusy(true)
    try {
      const r=await apiRequest('/api/orders/'+selectedOrder.id+'/action','POST',{action})
      const [orders,stats]=await Promise.all([apiRequest('/api/orders'),apiRequest('/api/profile/stats').catch(()=>null),refreshWallet()])
      setServerOrders(orders.orders||[])
      setSelectedOrder((orders.orders||[]).find((o:ServerOrder)=>o.id===selectedOrder.id)||r.order)
      if(stats) setProfileStats(stats)
      showNotice(action==='appeal'?'Апелляция открыта':action==='appeal_close'?'Апелляция закрыта, ордер продолжен':action==='cancel'?'Ордер отменён':action==='cancel_request'?'Запрос на отмену отправлен':action==='cancel_approve'?'Ордер отменён по согласию сторон':action==='cancel_reject'?'Запрос отклонён, сделка продолжается':'Статус ордера обновлён')
    } catch(e:any) { showNotice('Не удалось выполнить действие: '+e.message) }
    finally { setOrderActionBusy(false) }
  }
  useEffect(()=>{const t=window.setInterval(()=>setOrderClockNow(Date.now()),1000);return()=>window.clearInterval(t)},[])
  useEffect(()=>{
    if(!selectedOrder || authStatus!=='verified') return
    let alive=true
    const refreshSelectedOrder=async()=>{
      await refreshOrderMessages(selectedOrder.id)
      try{
        const r=await apiRequest('/api/orders')
        if(!alive)return
        const rows=r.orders||[]
        setServerOrders(rows)
        const latest=rows.find((o:ServerOrder)=>o.id===selectedOrder.id)
        if(latest)setSelectedOrder(latest)
      }catch{}
    }
    void refreshSelectedOrder()
    const timer=window.setInterval(refreshSelectedOrder,3500)
    return()=>{alive=false;window.clearInterval(timer)}
  },[selectedOrder?.id,authStatus])
  const userId = authUser?.id || (authStatus === 'checking' ? 'Проверка…' : 'Не подтверждён')
  const firstName = authUser?.first_name || 'Гость'
  const referralCode = authUser?.id ? 'ZVX' + authUser.id.slice(-6) : 'ZVXDEMO'





  const showNotice = (message: string) => { setNotice(message); if(noticeTimer.current!==null)window.clearTimeout(noticeTimer.current); noticeTimer.current=window.setTimeout(() => {setNotice('');noticeTimer.current=null}, 2800) }
  const createServerOrder = (offer: Offer) => { setOrderOffer(offer); setOrderRubAmount('') }
  const submitServerOrder = async () => {
    if(!orderOffer || orderSubmitting) return
    const rub=Number(orderRubAmount.replace(',','.')),price=Number(orderOffer.price)
    const minRub=Number(orderOffer.min_amount)*price
    const maxRub=Math.min(Number(orderOffer.max_amount),Number(orderOffer.available_amount))*price
    const usdt=Number((rub/price).toFixed(6))
    const epsilon=0.000001
    if(!Number.isFinite(rub)||rub<=0||rub<minRub-0.01||rub>maxRub+0.01||!Number.isFinite(usdt)||usdt<=0||usdt>Number(orderOffer.available_amount)+epsilon){showNotice('Сумма должна быть в пределах '+money(minRub)+'–'+money(maxRub)+' ₽');return}
    setOrderSubmitting(true)
    try {
      const createdResult=await apiRequest('/api/orders','POST',{offer_id:orderOffer.id,amount:usdt})
      const createdOrder=(createdResult?.order||createdResult?.data?.order||null) as ServerOrder|null
      if(!createdOrder?.id) throw new Error(createdResult?.message||createdResult?.code||'Сервер не вернул созданный ордер')
      // Open the order immediately from the successful POST response; list refresh must not block navigation.
      setOrderOffer(null);setOrderRubAmount('');setTab('Ордера')
      setSelectedOrder(createdOrder);setOrderMessages([]);setOrderMessageDraft('')
      if(createdResult.wallet){setWalletBalance(Number(createdResult.wallet.available_balance||0));setWalletInOrders(Number(createdResult.wallet.in_orders||0));setWalletTotalBalance(Number(createdResult.wallet.total_balance||0))}
      await refreshWallet()
      showNotice('Ордер создан: '+money(usdt,4)+' USDT зарезервировано · '+money(rub)+' ₽')
      void Promise.all([apiRequest('/api/offers'),apiRequest('/api/orders')]).then(([offersResult,ordersResult])=>{
        setOffers(offersResult.offers||[])
        setServerOrders(ordersResult.orders||[])
      }).catch((refreshError:any)=>showNotice('Ордер открыт. Не удалось обновить список: '+(refreshError?.message||'ошибка')))
      try{
        const messagesResult=await apiRequest('/api/orders/'+createdOrder.id+'/messages')
        setOrderMessages(messagesResult.messages||[])
      }catch(messageError:any){
        showNotice('Ордер создан. Чат пока недоступен: '+(messageError?.message||'ошибка'))
      }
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
    try { if(navigator.clipboard?.writeText) await navigator.clipboard.writeText(value); else { const el=document.createElement('textarea');el.value=value;el.style.position='fixed';el.style.opacity='0';document.body.appendChild(el);el.select();document.execCommand('copy');el.remove() } showNotice(label + ' скопирован в буфер обмена') }
    catch { showNotice('Не удалось скопировать '+label) }
  }

  if (!window.Telegram?.WebApp || (authStatus === 'failed' && authError === 'Telegram не передал initData')) return <main className="telegram-only-screen"><div className="telegram-only-card"><div className="brand-mark">Z</div><div className="eyebrow">ZENVEX · DIGITAL ASSETS</div><h1>Твоя площадка для свободного P2P-обмена</h1><p>ZENVEX — P2P-биржа USDT для прямой торговли между участниками. Прямые сделки и посредников, с гибкими условиями объявлений и контролем каждой сделки. Чтобы начать, открой мини-приложение через Telegram-бота @ZENVEXagent.</p><a className="secondary-button" href="https://t.me/ZENVEXagent">Открыть основной бот</a><button className="secondary-button auth-retry" onClick={()=>{setAuthStatus('checking');setAuthError('');setAuthRetry(x=>x+1)}}>Повторить вход</button><span className="demo-pill"><span /> TELEGRAM MINI APP</span></div></main>

  const visibleOrders = serverOrders.filter(o=>orderFilter==='open'?['created','accepted','paid'].includes(o.status):orderFilter==='completed'?['completed','cancelled'].includes(o.status):o.status==='disputed')
  const renderWalletAction = () => <section className="page-section trading-home wallet-action-page">
    <button type="button" className="secondary-button wallet-back-button" onClick={()=>setWalletAction(null)}><ArrowRight size={16} style={{transform:'rotate(180deg)'}}/> Назад в кошелёк</button>
    <section className="wallet-action-page-card" onFocusCapture={()=>setWalletInputFocused(true)} onBlurCapture={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node|null))setWalletInputFocused(false)}}>
      <span className="section-kicker">ZENVEX WALLET · TRC20</span>
      <div className={'wallet-action-symbol '+walletAction}>{walletAction==='deposit'?<ArrowDownToLine size={27}/>:walletAction==='withdraw'?<ArrowUpFromLine size={27}/>:<ArrowDownUp size={27}/>}</div>
      <h2>{walletAction==='deposit'?'Депозит USDT':walletAction==='withdraw'?'Вывод USDT':'Внутренний перевод'}</h2>
      <p className="order-amount-subtitle">{walletAction==='transfer'?'Перевод между аккаунтами ZENVEX по уникальному UID':'Tether USD · сеть TRON · стандарт TRC20'}</p>
      {walletAction==='deposit'?<div className="wallet-demo-alert"><ShieldCheck size={18}/><span><b>{walletLedgerMode?'TRON · автоматическое зачисление':'Мониторинг TRON · тестовый режим'}</b><small>{walletLedgerMode?'Подтверждённые переводы USDT TRC20 с надёжно определённым событием зачисляются во внутренний баланс. Переводы с неопределённым event ID не зачисляются.':'Адрес и мониторинг доступны в тестовой конфигурации. Не отправляй реальные USDT, пока биржа не переведена на production-режим.'}</small></span></div>:<div className="wallet-demo-alert"><ShieldCheck size={18}/><span><b>{walletAction==='transfer'?(walletLedgerMode?'Внутренний перевод USDT':'Внутренний тестовый перевод'):'Только тестирование'}</b><small>{walletAction==='transfer'?(walletLedgerMode?'Перевод между внутренними USDT-балансами ZENVEX по UID.':'Средства перемещаются только внутри тестовых балансов ZENVEX.'):'Вывод в блокчейн пока не подключён. Не отправляй реальные USDT через эту форму.'}</small></span></div>}
      {walletAction!=='transfer'&&<div className="wallet-network-row"><span>СЕТЬ ПЕРЕВОДА</span><b><i/> TRON (TRC20)</b></div>}
      {walletAction!=='deposit'&&<div className="order-amount-rate"><span>Текущий доступный баланс</span><b>{walletBalance.toFixed(6).replace(/0+$/,'').replace(/\.$/,'')} USDT</b></div>}
      {walletAction==='deposit'?<div className="wallet-action-form">
        {tronDepositLoading?<div className="wallet-instruction">Загружаем настройки адреса…</div>:tronDepositSaved?<><label className="order-amount-label">Твой адрес для входящих USDT · TRC20</label><div className="wallet-instruction"><b>{tronDepositSaved.address}</b><span>Адрес закреплён за UID {walletUid??'…'}. Перед переводом сверяй сеть и адрес. Замена адреса отключена.</span></div><button type="button" className="secondary-button" onClick={()=>void copy(tronDepositSaved.address,'TRON-адрес')}> <Copy size={16}/> Скопировать адрес</button><button type="button" className="primary-button" disabled={tronDepositScanning} onClick={()=>void scanTronDeposits()}>{tronDepositScanning?'Проверяем TRON…':'Проверить входящие переводы'} <ArrowRight size={16}/></button><div className="wallet-instruction"><b>Обнаруженные переводы</b><span>{tronDeposits.length?tronDeposits.map((d:any)=>String(d.amount)+' USDT · '+String(d.status==='credited'?'зачислен':d.status==='ignored'?'игнорируется':'обнаружен, не зачислен')+' · '+String(d.txid).slice(0,12)+'…').join('\\n'):'Подтверждённых переводов пока нет.'}</span></div></>:<>{tronLegacyAddress?<div className="wallet-instruction"><b>Требуется миграция старого адреса</b><span>Ранее сохранённый адрес не управляется Turnkey. Не отправляй на него USDT для автоматического зачисления. Сначала нужна безопасная миграция.</span></div>:<><div className="wallet-instruction"><b>Индивидуальный адрес ZENVEX</b><span>Создадим отдельный TRON-адрес для твоего UID через защищённое хранилище Turnkey. Адрес будет закреплён за аккаунтом.</span></div><button type="button" className="primary-button" disabled={tronDepositLoading} onClick={()=>void saveTronDeposit()}>{tronDepositLoading?'Создаём адрес…':'Создать мой TRON-адрес'} <ArrowRight size={16}/></button></>}</>}
        <p className="order-detail-disclaimer">Важно: это пока только мониторинг. Зачисляются только подтверждённые переводы с однозначно определённым событием TRC20. Не отправляй реальные USDT, пока production-конфигурация не будет отдельно проверена.</p>
      </div>:<form className="wallet-action-form" onSubmit={e=>{e.preventDefault();void submitWalletTestAction()}}>
      {walletAction==='withdraw'?<><label className="order-amount-label">Адрес получателя · TRC20</label><input className="market-input order-rub-input" value={walletDestination} onChange={e=>setWalletDestination(e.target.value)} placeholder="Введите тестовый адрес TRON"/><label className="order-amount-label">Сумма вывода · USDT</label><input className="market-input order-rub-input" value={walletAmount} onChange={e=>setWalletAmount(e.target.value)} inputMode="decimal" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} placeholder="Например, 5"/><div className="order-amount-rate"><span>Комиссия симулятора</span><b>0.00 USDT</b></div><div className="order-amount-rate"><span>К списанию</span><b>{(Number(walletAmount.replace(',','.'))||0).toFixed(2)} USDT</b></div><div className="wallet-instruction"><b>Тестовый вывод</b><span>Проверяется списание с баланса и сохранение операции. Перевод в сеть TRON не выполняется.</span></div></>:<><div className="wallet-uid-label-row"><label className="order-amount-label">UID получателя</label></div><div className="wallet-uid-input-row"><input className="market-input order-rub-input" value={walletTransferUid} onChange={e=>setWalletTransferUid(e.target.value.replace(/\D/g,''))} inputMode="numeric" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} placeholder="Введи UID"/><button type="button" className="wallet-address-book-trigger" onClick={()=>{setWalletContactsOpen(true);void loadWalletContacts()}} aria-label="Открыть доверенные UID" title="Адресная книга"><BookUser size={20}/></button></div><button type="button" className="wallet-save-contact" disabled={walletContactSaving||!walletTransferUid.trim()} onClick={()=>void saveWalletContact()}>{walletContactSaving?'Проверяем UID…':'＋ Добавить UID в доверенные'}</button><label className="order-amount-label">Сумма перевода · USDT</label><input className="market-input order-rub-input" value={walletAmount} onChange={e=>setWalletAmount(e.target.value)} inputMode="decimal" placeholder="Например, 5"/><div className="order-amount-rate"><span>К переводу</span><b>{(Number(walletAmount.replace(',','.'))||0).toFixed(6)} USDT</b></div><div className="order-amount-rate"><span>Комиссия</span><b>0.000000 USDT</b></div><div className="wallet-instruction"><b>Проверь UID перед отправкой</b><span>Перевод будет зачислен на баланс указанного пользователя. Отменить выполненный внутренний перевод нельзя.</span></div></>}
      <button type="submit" className="primary-button" disabled={walletBusy}>{walletBusy?'Выполняем…':walletAction==='withdraw'?'Проверить тестовый вывод':'Перевести USDT'} <ArrowRight size={16}/></button>
      
      </form>}
      {walletAction!=='deposit'&&<p className="order-detail-disclaimer">{walletAction==='transfer'?'Внутренний перевод работает только с тестовым балансом ZENVEX.':'Списание тестового баланса выполняется без отправки транзакции в TRON.'}</p>}
    </section>
  </section>
  const renderExchange = () => {
    return <section className="page-section trading-home">
      <section className="home-wallet-card">
        <div className="home-wallet-top"><div><span className="section-kicker">ZENVEX WALLET · TRC20</span><h2>Мой кошелёк</h2></div></div>
        <div className="home-wallet-balance"><div><small>ОБЩИЙ БАЛАНС</small><strong>{walletTotalBalance.toFixed(2)} <em>USDT</em></strong><span>{walletLedgerMode?'ВНУТРЕННИЙ РЕЕСТР · ≈ </div><div className="home-wallet-token" aria-label="Tether USD"><svg viewBox="0 0 64 64" role="img" aria-hidden="true"><circle cx="32" cy="32" r="27" fill="#26A17B"/><path fill="#fff" d="M14 15h36v7H35.5v13h-7V22H14z"/><path fill="#fff" d="M28.5 36h7v13h-7z"/><ellipse cx="32" cy="35" rx="18" ry="5.2" fill="none" stroke="#fff" strokeWidth="2.8"/></svg></div></div>
        <div className="home-wallet-stats"><div><small>ДОСТУПНО</small><b>{walletBalance.toFixed(2)} USDT</b></div><div><small>В ОРДЕРАХ</small><b>{walletInOrders.toFixed(2)} USDT</b></div></div>
        <div className="home-wallet-actions">
          <button type="button" className="p2p-wallet-button deposit" onClick={()=>{setWalletAmount('');setTronDepositSaved(null);setTronDeposits([]);setWalletAction('deposit');void loadTronDeposit()}}><ArrowDownToLine size={19}/><span><b>Депозит</b><small>Пополнить USDT</small></span><ChevronRight size={17}/></button>
          {!walletLedgerMode&&<button type="button" className="p2p-wallet-button withdraw" onClick={()=>{setWalletAmount('10');setWalletAction('withdraw')}}><ArrowUpFromLine size={19}/><span><b>Вывод</b><small>Вывести USDT</small></span><ChevronRight size={17}/></button>}
          <button type="button" className="p2p-wallet-button transfer" style={{gridColumn:'1 / -1'}} onClick={()=>{setWalletAmount('');setWalletTransferUid('');setWalletAction('transfer')}}><ArrowDownUp size={19}/><span><b>Внутренний перевод</b><small>По уникальному UID</small></span><ChevronRight size={17}/></button>
        </div>
        <div className="home-wallet-foot"><ShieldCheck size={14}/> {walletLedgerMode?'ВНУТРЕННИЙ РЕЕСТР USDT · TRON TRC20':'ТЕСТОВЫЙ РЕЖИМ · БЕЗ РЕАЛЬНЫХ ПЕРЕВОДОВ'}</div>
      </section>
      <div className="p2p-home-hero p2p-home-hero-clean">
        <div className="p2p-clean-kicker"><span className="p2p-live-dot"/> P2P MARKET <span className="p2p-clean-line"/></div>
        <div className="p2p-clean-title">
          <span className="p2p-clean-overline">ОБМЕН КРИПТОВАЛЮТЫ</span>
          <h1>ТВОИ УСЛОВИЯ.<br/><em>ТВОЯ СДЕЛКА.</em></h1>
          <p>Покупай и продавай USDT напрямую — выбирай курс и подходящее объявление.</p>
        </div>
        <div className="p2p-clean-pair">
          <span className="p2p-clean-currency"><b>₽</b><span>RUB</span></span>
          <span className="p2p-clean-swap" aria-label="обмен"><ArrowDownUp size={20}/></span>
          <span className="p2p-clean-currency"><b>₮</b><span>USDT</span></span>
          <span className="p2p-clean-network">TRON NETWORK · TRC20</span>
        </div>
        <div className="p2p-clean-bottom"><span>ПРЯМЫЕ СДЕЛКИ</span><span>ПРОЗРАЧНЫЕ УСЛОВИЯ</span><span>КОНТРОЛЬ ОРДЕРА</span></div>
      </div>
      <section className="p2p-trust-panel p2p-benefits-panel">
        <div className="p2p-trust-heading"><span className="section-kicker">ZENVEX P2P</span><b>Торговля без лишнего шума</b><small>Всё важное для работы с объявлениями и сделками — в одном пространстве.</small></div>
        <div className="p2p-trust-grid">
          <article><span className="p2p-trust-icon"><ArrowDownUp size={19}/></span><b>Прямой обмен</b><small>Общайся и заключай сделки напрямую с другими участниками</small></article>
          <article><span className="p2p-trust-icon"><ShieldCheck size={19}/></span><b>Контроль сделки</b><small>Сам выбирай курс, сумму и условия каждого объявления</small></article>
          <article><span className="p2p-trust-icon"><Headphones size={19}/></span><b>Поддержка</b><small>Поддержка рядом, когда нужна помощь с работой платформы</small></article>
        </div>
        <div className="p2p-trust-note"><ShieldCheck size={13}/> Не передавай коды Telegram и проверяй поступление средств перед подтверждением сделки.</div>
      </section>
      <div className="p2p-home-actions">
        <button className="p2p-home-action p2p-home-buy" onClick={()=>{setMarketSide('sell');setTab('Объявления')}}><span className="p2p-action-index">01 / BUY</span><span className="p2p-action-main"><b>Купить USDT</b><ArrowRight size={20}/></span><small>Выбрать объявление продавца</small></button>
        <button className="p2p-home-action p2p-home-sell" onClick={()=>{setMarketSide('buy');setTab('Объявления')}}><span className="p2p-action-index">02 / SELL</span><span className="p2p-action-main"><b>Продать USDT</b><ArrowRight size={20}/></span><small>Найти покупателя и условия</small></button>
      </div>
      <div className="p2p-home-section-head"><div><span className="section-kicker">ОБМЕН МЕЖДУ УЧАСТНИКАМИ</span><h2>P2P-объявления</h2></div><button className="text-link" onClick={()=>setTab('Объявления')}>Все P2P <ArrowRight size={15}/></button></div>
      <div className="p2p-home-offers">
        {offers.slice(0,4).map((offer,i)=><article className="p2p-home-offer" key={offer.id} style={{animationDelay:(i*80)+'ms'}}>
          <div className="p2p-home-offer-user"><span className="p2p-home-avatar">{(offer.owner_name||'Z').slice(0,1).toUpperCase()}</span><div><button className="profile-name-link" onClick={()=>openPublicProfile(offer.owner_id)}>{offer.owner_name||'Участник ZENVEX'}</button><small>{offer.owner_role==='superadmin'&&<button className="staff-badge staff-admin badge-trigger" onClick={()=>setBadgeInfo('admin')}><AdminIcon/> ADMIN</button>}{(offer.owner_role==='admin'||offer.owner_role==='operator')&&<button className="staff-badge staff-operator badge-trigger" onClick={()=>setBadgeInfo('team')}>◆ TEAM</button>}{offer.verified_maker&&<button className="verified-maker-icon badge-trigger" title="Проверенный мейкер" aria-label="Проверенный мейкер" onClick={()=>setBadgeInfo('verified')}><VerifiedIcon size={18}/></button>}{offer.owner_role==='user'&&!offer.verified_maker?'P2P участник':null}</small></div></div>
          <div className="p2p-home-rate"><b>{money(Number(offer.price))} ₽</b><small>за 1 USDT</small></div>
          <div className="p2p-home-limits"><span>Лимит сделки <b>{money(Number(offer.min_amount)*Number(offer.price),0)}–{money(Number(offer.max_amount)*Number(offer.price),0)} RUB</b></span><span>Доступно <b>{money(Number(offer.available_amount),4)} USDT</b></span></div>
          {offer.terms&&<div className="offer-terms-visible"><small>ОПИСАНИЕ</small><p>{offer.terms}</p></div>}
          <button onClick={()=>createServerOrder(offer)}>{offer.side==='sell'?'Купить USDT':'Продать USDT'} <ArrowRight size={15}/></button>
        </article>)}
      </div>
      <div className="p2p-home-shortcuts"><button onClick={()=>setTab('Ордера')}><ClipboardList size={18}/><span><b>Мои ордера</b><small>{serverOrders.length} сделок и заявок</small></span><ChevronRight size={17}/></button><button onClick={()=>setTab('Рефералы')}><Users size={18}/><span><b>Партнёрская программа</b><small>{referralCount} приглашённых</small></span><ChevronRight size={17}/></button></div>
      <section className="zenvex-home-faq">
        <div className="zenvex-section-label"><span>HELP CENTER / 04</span><i>ANSWERS</i></div>
        <h2>Частые вопросы</h2>
        <p className="zenvex-faq-intro">Коротко о том, как устроена торговля на ZENVEX.</p>
        <details className="zenvex-faq-item"><summary>Как начать торговать?</summary><p>Открой «Объявления», выбери покупку или продажу USDT, сравни курс и лимиты. Выбери подходящее предложение и создай ордер.</p></details>
        <details className="zenvex-faq-item"><summary>Как разместить своё объявление?</summary><p>Перейди в раздел «Ордера» и открой создание объявления. Укажи направление, курс, лимиты, доступный объём и условия для контрагента.</p></details>
        <details className="zenvex-faq-item"><summary>Как проходит сделка?</summary><p>После создания ордера следуй его статусам, общайся с контрагентом во встроенном чате и подтверждай действия только после самостоятельной проверки оплаты.</p></details>
        <details className="zenvex-faq-item"><summary>Платформа хранит мои деньги?</summary><p>Да. Средства по сделке хранятся в ордере на бирже до её завершения. После выполнения условий сделки средства переводятся получателю.</p></details>
        <details className="zenvex-faq-item"><summary>Что делать, если возник спор?</summary><p>Открой нужный ордер и используй доступное действие апелляции. Сохрани подтверждения и переписку по сделке.</p></details>
        <div className="zenvex-faq-support"><span><Headphones size={18}/></span><div><b>Нужна помощь?</b><small>Онлайн-поддержка прямо на сайте</small></div><button type="button" onClick={()=>{setTab("Профиль");setSupportMessage("");setSupportOpen(true)}}>Написать <ArrowRight size={15}/></button></div>
      </section>
    </section>
  }
  const resumeAdminAppeal=async(orderId:number)=>{
    if(orderActionBusy)return
    if(!window.confirm('Вернуть ордер №'+orderId+' в работу? Резерв останется замороженным до завершения сделки.'))return
    setOrderActionBusy(true)
    try{
      const result=await apiRequest('/api/admin/orders/'+orderId+'/resume','POST',{})
      const [orders,users,myOrders]=await Promise.all([apiRequest('/api/admin/orders'),apiRequest('/api/admin/users'),apiRequest('/api/orders')])
      setAdminOrders(orders.orders||[]);setAdminUsers(users.users||[]);setServerOrders(myOrders.orders||[])
      setSelectedOrder((myOrders.orders||[]).find((o:ServerOrder)=>o.id===orderId)||result.order)
      setOrderDetailsExpanded(false)
      showNotice('Ордер №'+orderId+' возвращён в работу. Резерв сохранён.')
    }catch(error:any){showNotice('Не удалось вернуть ордер: '+(error?.message||'ошибка'))}
    finally{setOrderActionBusy(false)}
  }
  const resolveAdminAppeal=async(orderId:number,winner:'buyer'|'seller')=>{
    if(adminAppealBusy!==null)return
    const side=winner==='buyer'?'покупателя':'продавца'
    if(!window.confirm('Закрыть апелляцию по ордеру №'+orderId+' в пользу '+side+'? Средства будут перечислены согласно решению.'))return
    setAdminAppealBusy(orderId)
    try{
      await apiRequest('/api/admin/orders/'+orderId+'/resolve','POST',{winner})
      const [orders,users,myOrders]=await Promise.all([apiRequest('/api/admin/orders'),apiRequest('/api/admin/users'),apiRequest('/api/orders')])
      setAdminOrders(orders.orders||[])
      setAdminUsers(users.users||[])
      setServerOrders(myOrders.orders||[])
      if(selectedOrder?.id===orderId)setSelectedOrder(null)
      showNotice('Апелляция №'+orderId+' закрыта в пользу '+side)
    }catch(error:any){showNotice('Не удалось закрыть апелляцию: '+(error?.message||'ошибка'))}
    finally{setAdminAppealBusy(null)}
  }
  const renderOrders = () => <section className="page-section orders-page bybit-page">
    <div className="page-heading"><span className="section-kicker">ZENVEX · P2P DESK</span><h1>Ордера<span>.</span></h1><p>Все твои сделки, сообщения и статусы в одном месте.</p></div>


    <div className="orders-tabs bybit-status-tabs"><button className={orderFilter==='open'?'active':''} onClick={()=>setOrderFilter('open')}>Открытые <i>{serverOrders.filter(o=>['created','accepted','paid'].includes(o.status)).length}</i></button><button className={orderFilter==='completed'?'active':''} onClick={()=>setOrderFilter('completed')}>Завершённые <i>{serverOrders.filter(o=>['completed','cancelled'].includes(o.status)).length}</i></button><button className={orderFilter==='appeals'?'active':''} onClick={()=>setOrderFilter('appeals')}>На апелляции <i>{serverOrders.filter(o=>o.status==='disputed').length}</i></button></div>
    {visibleOrders.length>0?<div className="order-list bybit-order-list">{visibleOrders.map(o=>{
      const isBuyer=o.buyer_id===authUser?.id
      const nick=o.counterparty_name||'Контрагент'
      const statusText=o.status==='created'?'Ожидает принятия':o.status==='accepted'?'Ожидает оплаты':o.status==='paid'?'Ожидает перевода':o.status==='completed'?'Завершён':o.status==='cancelled'?'Отменён':'На апелляции'
      return <article className="bybit-order bybit-order-row" key={o.id} onClick={()=>openOrder(o)}>
        <div className="bybit-order-title"><b className={isBuyer?'order-buy-label':'order-sell-label'}>{isBuyer?'Покупка':'Продажа'} USDT</b><span className={'order-state state-'+o.status}>{statusText}</span></div>
        <div className="bybit-order-values"><div><small>Сумма RUB</small><b>{money(Number(o.amount)*Number(o.price))} RUB</b></div><div><small>Цена</small><b>{money(Number(o.price))} RUB</b></div><div><small>Количество USDT</small><b>{money(Number(o.amount),4)} USDT</b></div></div>
        <div className="bybit-order-meta"><span>Ордер №{o.id}</span><span className="order-counterparty">{nick}</span><time>{dateTime(new Date(o.created_at).getTime())}</time></div>
        <div className="order-card-actions"><button className="order-card-profile" onClick={e=>{e.stopPropagation();void openPublicProfile(o.counterparty_id)}}>Профиль</button>{o.status==='completed'&&!o.rated_by_me&&<button className="order-card-review" onClick={e=>{e.stopPropagation();openRatingModal(o)}} onPointerUp={e=>{e.stopPropagation();openRatingModal(o)}}>Оставить отзыв ★</button>}{o.status==='completed'&&o.rated_by_me&&<button type="button" className="order-card-review order-card-review-done" disabled>Отзыв оставлен ✓</button>}<button className="order-open-button" onClick={e=>{e.stopPropagation();void openOrder(o)}}>Открыть ордер <ChevronRight size={14}/></button></div>
      </article>
    })}</div>:<div className="orders-empty-state">{orderFilter==='open'?'Пока нет открытых ордеров':orderFilter==='completed'?'Завершённых и отменённых ордеров пока нет':'Апелляций пока нет'}</div>}
    <div className="home-info-note"><ShieldCheck size={17}/><span>Чат доступен только участникам сделки. Не переходи в сторонние мессенджеры и не сообщай коды Telegram.</span></div>
    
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
    <div className="orders-tabs bybit-status-tabs market-workspace-tabs"><button className={offerManagerTab==='market'?'active':''} onClick={()=>setOfferManagerTab('market')}>P2P-рынок</button><button className={offerManagerTab==='open'?'active':''} onClick={()=>setOfferManagerTab('open')}>Объявления</button></div>
    {offerManagerTab==='market'&&<>

    <input className="market-search-input" value={marketSearch} onChange={e=>setMarketSearch(e.target.value)} placeholder="Поиск по имени, условиям объявления…"/>
    <div className="p2p-market-tabs"><button className={marketSide==='sell'?'active':''} onClick={()=>setMarketSide('sell')}>Покупка</button><button className={marketSide==='buy'?'active':''} onClick={()=>setMarketSide('buy')}>Продажа</button></div>
    <div className="bybit-market-filters"><label>Сумма RUB<input className="market-input" inputMode="decimal" value={marketAmountFilter} onChange={e=>setMarketAmountFilter(e.target.value)} placeholder="Любая сумма"/></label><label>Сортировка<select className="market-input" value={marketSort} onChange={e=>setMarketSort(e.target.value as 'price'|'orders')}><option value="price">По цене</option><option value="orders">По числу сделок</option></select></label></div>
    <div className="market-list-heading"><b>{marketSide==='sell'?'Купить USDT':marketSide==='buy'?'Продать USDT':'Все предложения'}</b><span>{visibleOffers.length} объявлений</span></div>
    {marketLoading?<div className="empty-state">Загружаем P2P-объявления…</div>:<div className="bybit-market-list">{visibleOffers.map(o=><article className="bybit-maker-card zenvex-maker-card" key={o.id}>
       <div className="maker-card-head"><div className="bybit-maker-identity"><span className="bybit-maker-avatar">{(o.owner_name||'U').slice(0,1).toUpperCase()}</span><div className="maker-identity-copy"><b>{o.owner_name||'Участник ZENVEX'}</b><small>{o.owner_total_orders||0} сделок <i>·</i> {o.owner_completion_rate||0}% завершено <i>·</i> ★ {Number(o.owner_rating||0)>0?Number(o.owner_rating).toFixed(1):'—'}</small></div>{o.verified_maker&&<button className="verified-maker-icon badge-trigger" onClick={()=>setBadgeInfo('verified')} title="Проверенный мейкер"><VerifiedIcon size={16}/></button>}{o.owner_role==='superadmin'&&<button className="staff-badge staff-admin badge-trigger" onClick={()=>setBadgeInfo('admin')}><AdminIcon/> ADMIN</button>}{['admin','operator'].includes(o.owner_role||'')&&<button className="staff-badge staff-operator badge-trigger" onClick={()=>setBadgeInfo('team')}>◆ TEAM</button>}</div><button className="maker-profile-link" onClick={()=>openPublicProfile(o.owner_id)}>Профиль <ChevronRight size={14}/></button></div>
       <div className="maker-deal-type"><span className={o.side==='sell'?'maker-deal-type-sell':'maker-deal-type-buy'}>{o.side==='sell'?'ПОКУПКА USDT':'ПРОДАЖА USDT'}</span><span>ОБЪЯВЛЕНИЕ P2P</span></div>
       <div className="maker-price-strip"><div><small>КУРС ЗА 1 USDT</small><b>{money(Number(o.price),2)} ₽</b></div><span className="maker-pair-tag">USDT / RUB</span></div>
       <div className="maker-facts-grid"><div className="maker-limit-fact"><small>ЛИМИТЫ СДЕЛКИ</small><b>{money(Number(o.min_amount)*Number(o.price),0)} – {money(Number(o.max_amount)*Number(o.price),0)} ₽</b><span>≈ {money(Number(o.min_amount),2)} – {money(Number(o.max_amount),2)} USDT</span></div><div><small>ДОСТУПНО СЕЙЧАС</small><b>{money(Number(o.available_amount),4)} USDT</b></div></div>
       {o.terms&&<div className="maker-terms-panel"><small>УСЛОВИЯ ПРОДАВЦА</small><p>{o.terms}</p></div>}
       <div className="maker-card-footer"><span><ShieldCheck size={15}/> Сделка через ордер ZENVEX</span><button className={o.side==='sell'?'buy-ad':'sell-ad'} onClick={()=>createServerOrder(o)}>{o.side==='sell'?'Купить USDT':'Продать USDT'} <ArrowRight size={16}/></button></div>
     </article>)}</div>}
     <div className="home-info-note"><ShieldCheck size={17}/><span>Проверяй ник контрагента и условия до создания ордера. Платформа не принимает банковские платежи и не выполняет автоматический перевод USDT.</span></div>
    </>}
    {offerManagerTab!=='market'&&<section className="order-ads-management market-own-ads">
      <div className="list-heading offer-management-heading"><b>Мои объявления</b><div><span>{myOffers.length}</span><button className="offer-create-button" onClick={openNewOffer} aria-label="Создать объявление"><Plus size={18}/></button></div></div>
      <div className="offer-management-list">{myOffers.map(o=><article className="offer-management-card offer-detail-card" key={o.id}>
        <div className="offer-detail-head"><b className={o.side==='buy'?'order-buy-label':'order-sell-label'}>{o.side==='buy'?'Покупка':'Продажа'} USDT</b><span className={'order-state '+(o.status==='active'?'state-active':o.status==='paused'?'state-cancelled':'state-completed')}>{o.status==='active'?'Активно':o.status==='paused'?'Пауза':'Закрыто'}</span></div>
        <div className="offer-detail-date">{o.created_at?dateTime(new Date(o.created_at).getTime()):'Объявление ZENVEX'}</div>
        <div className="offer-detail-rows">
          <div><span>Цена</span><b>{money(Number(o.price),2)} RUB/USDT</b></div>
          <div><span>Общее количество</span><b>{money(Number(o.max_amount),4)} USDT</b></div>
          <div><span>Доступно сейчас</span><b>{money(Number(o.available_amount),4)} USDT</b></div>
          <div><span>Лимиты</span><b>{money(Number(o.min_amount)*Number(o.price),0)} – {money(Number(o.max_amount)*Number(o.price),0)} RUB</b></div>
          <div className="offer-detail-id"><span>ID объявления</span><b>{o.id}</b><button type="button" onClick={()=>{void navigator.clipboard?.writeText(String(o.id));showNotice('ID объявления скопирован')}} aria-label="Скопировать ID"><Copy size={16}/></button></div>
        </div>
        <div className="offer-detail-payments"><span>Способ оплаты</span><b>{(o.payment_methods||[]).length?(o.payment_methods||[]).join(' · '):'По договорённости'}</b></div>
        {o.terms&&<div className="offer-terms-visible"><small>УСЛОВИЯ ОБЪЯВЛЕНИЯ</small><p>{o.terms}</p></div>}
        <div className="offer-management-actions"><button className="secondary-button" disabled={o.status==="closed"} onClick={()=>editOffer(o)}>Редактировать</button><select aria-label="Статус объявления" value={o.status||'active'} onChange={e=>apiRequest('/api/offers/'+o.id+'/status','POST',{status:e.target.value}).then(async()=>{const [m,f]=await Promise.all([apiRequest('/api/offers?mine=1'),apiRequest('/api/offers')]);setMyOffers(m.offers||[]);setOffers(f.offers||[]);showNotice('Статус объявления обновлён')}).catch(err=>showNotice('Не удалось изменить объявление: '+err.message))}><option value="active">Активно</option><option value="paused">Пауза</option><option value="closed">Закрыть</option></select><button className="delete-offer-button" onClick={()=>deleteOffer(o)}><LogOut size={14}/> Удалить</button></div>
      </article>)}</div>
    </section>}
    {offerComposerOpen&&createPortal(<div className="zenvex-modal-backdrop offer-composer-backdrop" onClick={()=>setOfferComposerOpen(false)}><section className="zenvex-order-detail offer-composer-modal" onClick={e=>e.stopPropagation()}>
      <div className="order-detail-header"><div><span className="section-kicker">ZENVEX · P2P AD</span><h2>{editingOfferId?'Редактировать объявление':'Новое объявление'}</h2><small>Заполни параметры и опубликуй предложение</small></div><button className="zenvex-modal-close" onClick={()=>setOfferComposerOpen(false)} aria-label="Закрыть"><X size={18}/></button></div>
      <div className="p2p-create-panel">
        <div className="p2p-side-switch"><button className={offerSide==='buy'?'active':''} onClick={()=>setOfferSide('buy')}>Покупаю USDT</button><button className={offerSide==='sell'?'active':''} onClick={()=>setOfferSide('sell')}>Продаю USDT</button></div>
        <label>Цена за 1 USDT · RUB</label><input className="market-input" value={offerPrice} onChange={e=>setOfferPrice(e.target.value)} inputMode="decimal" placeholder="Укажи свой курс"/>
        <div className="offer-form-grid"><div><label>Мин. сумма · RUB</label><input className="market-input" value={offerMin} onChange={e=>setOfferMin(e.target.value)} inputMode="decimal" placeholder="Минимум ₽"/><small className="amount-convert-hint">≈ {Number(offerPrice)>0&&Number(offerMin)>0?money(Number(offerMin.replace(',','.'))/Number(offerPrice))+' USDT':'— USDT'}</small></div><div><label>Макс. сумма · RUB</label><input className="market-input" value={offerMax} onChange={e=>setOfferMax(e.target.value)} inputMode="decimal" placeholder="Максимум ₽"/><small className="amount-convert-hint">≈ {Number(offerPrice)>0&&Number(offerMax)>0?money(Number(offerMax.replace(',','.'))/Number(offerPrice))+' USDT':'— USDT'}</small></div></div>
        <label>Объём объявления · RUB</label><input className="market-input" value={offerAvailable} onChange={e=>setOfferAvailable(e.target.value)} inputMode="decimal" placeholder="Сколько рублей доступно"/><small className="amount-convert-hint">Объём в USDT: {Number(offerPrice)>0&&Number(offerAvailable)>0?money(Number(offerAvailable.replace(',','.'))/Number(offerPrice))+' USDT':'—'}</small>
        <label>Условия сделки</label><textarea className="market-input" rows={3} value={offerTerms} onChange={e=>setOfferTerms(e.target.value)} placeholder="Опиши условия обмена и важные детали"/>
        <div className="offer-form-actions"><button className="primary-button" onClick={publishOffer}>{editingOfferId?'Сохранить изменения':'Опубликовать объявление'} <ArrowRight size={16}/></button>{editingOfferId&&<button className="secondary-button" onClick={cancelOfferEdit}>Отмена</button>}</div>
      </div>
    </section></div>,document.body)}
  
  </section>

  const renderReferrals = () => <section className="page-section referrals-page">
    <div className="page-heading"><span className="section-kicker">ZENVEX PARTNER PROGRAM</span><h1>Твоя сеть.<br/><span>Твой статус.</span></h1><p>Приглашай активных участников в P2P-маркет ZENVEX и отслеживай их прогресс.</p></div>
    <div className="referral-link-card"><span className="section-kicker">ТВОЯ ПЕРСОНАЛЬНАЯ ССЫЛКА</span><b>{referralCode}</b><p>Каждый участник, который зарегистрируется по твоей ссылке, появится в списке приглашений.</p><button className="primary-button" onClick={()=>copy('https://t.me/ZENVEXagent?start='+referralCode,'Реферальная ссылка')}><Copy size={15}/> Скопировать приглашение</button></div>
    <div className="referral-metrics"><div><small>ПРИГЛАШЕНО</small><b>{referralCount}</b><span>всего регистраций</span></div><div><small>АКТИВНЫЕ</small><b>{referralStats.active}<i> / 25</i></b><span>выполнили условия</span></div><div><small>ОБОРОТ СЕТИ</small><b>{money(Number(referralStats.referred_turnover_rub/90))} USDT</b><span>по завершённым сделкам</span></div></div>
    <div className="referral-progress-card"><div className="referral-progress-top"><div><span className="section-kicker">VERIFIED MAKER</span><h2>{referralStats.verified_maker?'Статус получен':'Путь к галочке'}</h2></div><span className="referral-progress-count">{referralStats.active}/25</span></div><p>{referralStats.verified_maker?'Ты выполнил условия программы. Отметка проверенного мейкера доступна в твоих объявлениях.':`Осталось активных партнёров: ${Math.max(0,25-referralStats.active)}. Одного запуска бота недостаточно.`}</p><div className="referral-progress-track"><span style={{width:Math.min(100,referralStats.active/25*100)+'%'}}/></div><small>Учитываются приглашённые участники, которые создали объявление и завершили минимум одну сделку с ненулевым оборотом.</small></div>
    <div className="referral-list-head"><div><span className="section-kicker">YOUR NETWORK</span><h2>Приглашённые участники</h2></div><b>{referralPeople.length}</b></div>
    <div className="referral-people-list">{referralPeople.length===0?<div className="trade-empty"><div className="trade-empty-icon"><Users size={22}/></div><b>Пока нет приглашений</b><p>Скопируй свою ссылку и поделись ей. Новые участники появятся здесь.</p></div>:referralPeople.map((p,i)=><article className="referral-person-card" key={p.username||p.created_at+i}>
      <div className="referral-person-top"><span className="referral-person-avatar">{(p.first_name||'U').slice(0,1).toUpperCase()}</span><div className="referral-person-identity"><b>{p.first_name||'Пользователь Telegram'}</b><span>Участник ZENVEX</span></div><span className={'referral-person-status '+(p.is_active?'is-active':'')}>{p.is_active?'Активен':'Не активен'}</span></div>
      <div className="referral-person-details"><div><small>РЕГИСТРАЦИЯ</small><b>{new Date(p.created_at).toLocaleDateString('ru-RU')}</b></div><div><small>ОБЪЯВЛЕНИЕ</small><b>{p.published_offer?'Создано':'Не создано'}</b></div><div><small>ОБОРОТ</small><b>{money(Number(p.turnover_rub||0)/90)} USDT</b></div></div>
    </article>)}</div>
    <div className="referral-rules-card"><div className="referral-rules-icon"><ShieldCheck size={19}/></div><div><h3>Как получить статус проверенного мейкера?</h3><p>Пригласи 25 участников. Каждый должен создать хотя бы одно объявление и провести минимум одну завершённую сделку с ненулевым оборотом. Одного нажатия /start недостаточно. Оборот учитывается только по ордерам со статусом «Завершён».</p></div></div>
  </section>

  useEffect(()=>{
    if(authStatus!=='verified')return
    let alive=true
    const refreshIdentityAndAdmin=async()=>{
      try{
        const me=await apiRequest('/api/me')
        if(alive&&me.user)setAuthUser(me.user)
      }catch{}
      if(!alive||!['admin','superadmin'].includes(authUser?.role||'')||tab!=='Профиль')return
      try{
        const [users,orders]=await Promise.all([apiRequest('/api/admin/users'),apiRequest('/api/admin/orders')])
        if(alive){setAdminUsers(users.users||[]);setAdminOrders(orders.orders||[])}
      }catch{}
    }
    void refreshIdentityAndAdmin()
    const timer=window.setInterval(refreshIdentityAndAdmin,5000)
    return()=>{alive=false;window.clearInterval(timer)}
  },[authStatus,authUser?.role,tab])

  const renderProfile = () => <section className="page-section clean-profile">
    <div className="profile-hero"><div className="profile-avatar-large">{firstName.slice(0,1).toUpperCase()}</div><div className="profile-identity"><span className="section-kicker">PERSONAL ACCOUNT</span><div className="profile-title-row"><h1>{firstName}</h1><div className="profile-status-badges">{(profileStats.verified_maker||referralStats.verified_maker)&&<button className="verified-maker-icon badge-trigger" title="Проверенный мейкер" aria-label="Проверенный мейкер" onClick={()=>setBadgeInfo('verified')}><VerifiedIcon size={14}/></button>}{authUser?.role==='superadmin'&&<button className="staff-badge staff-admin badge-trigger" onClick={()=>setBadgeInfo('admin')}><AdminIcon/> ADMIN</button>}{['admin','operator'].includes(authUser?.role||'')&&<button className="staff-badge staff-operator badge-trigger" onClick={()=>setBadgeInfo('team')}>◆ TEAM</button>}</div></div><div className="profile-id-row"><p className="profile-user-id">TELEGRAM ID · {userId}</p><button type="button" className="uid-copy-button" onClick={()=>walletUid&&copy(String(walletUid),'UID')} disabled={!walletUid} aria-label="Скопировать UID ZENVEX"><span>UID</span><b>{walletUid??'…'}</b><Copy size={14}/></button></div></div></div>
    <div className="profile-rank-card"><div><span className="section-kicker">ТВОЙ СТАТУС</span><b>{profileStats.level}</b><small>Репутация участника ZENVEX</small></div><div className="rank-symbol">✦</div></div>
    <div className="profile-kpi-grid"><button type="button" className="profile-turnover-kpi" onClick={()=>{setOwnTurnoverOpen(v=>!v);if(!ownTurnoverOpen)void loadOwnTurnover(7)}} aria-expanded={ownTurnoverOpen}><small>ОБОРОТ</small><b>{money(Number(profileStats.turnover_usdt||profileStats.turnover_rub/90))} USDT</b><span>{ownTurnoverOpen?'Скрыть график':'Нажми, чтобы открыть график'}</span></button><div><small>ЗАВЕРШЕНО</small><b>{profileStats.completed_orders}</b><span>Успешные операции</span></div><button type="button" className="profile-rating-kpi" onClick={()=>void openOwnReviews()} aria-label="Открыть отзывы и рейтинг"><small>РЕЙТИНГ</small><b>{profileStats.rating_count?Number(profileStats.rating_average).toFixed(1)+' ★':'—'}</b><span>Посмотреть отзывы <ChevronRight size={13}/></span></button><div><small>ПРИГЛАШЕНО</small><b>{referralCount}</b><span>Регистрации по ссылке</span></div></div>
    {ownTurnoverOpen&&<div className="public-turnover-chart own-turnover-chart"><div className="public-turnover-heading"><div><span className="section-kicker">TRADE ACTIVITY</span><h3>Мой оборот</h3></div><b>{money(ownTurnoverPoints.reduce((sum,p)=>sum+Number(p.turnover_usd||0),0))} $</b></div><div className="public-turnover-periods">{[1,7,14,30].map(days=><button type="button" key={days} className={ownTurnoverPeriod===days?'active':''} onClick={()=>void loadOwnTurnover(days)}>{days===1?'1 день':days+' дней'}</button>)}</div>{ownTurnoverLoading?<div className="public-turnover-empty">Загружаем график…</div>:ownTurnoverPoints.length?<><svg className="public-turnover-svg" viewBox="0 0 320 112" role="img" aria-label="График моего оборота в долларах"><line x1="8" y1="94" x2="312" y2="94"/><line x1="8" y1="54" x2="312" y2="54"/><line x1="8" y1="14" x2="312" y2="14"/><polyline className="public-turnover-area" points={'8,94 '+ownTurnoverPoints.map((p,i)=>{const max=Math.max(1,...ownTurnoverPoints.map(x=>Number(x.turnover_usd||0)));const x=8+(i*Math.max(1,304/(ownTurnoverPoints.length-1||1)));const y=94-(Number(p.turnover_usd||0)/max)*78;return x.toFixed(1)+','+y.toFixed(1)}).join(' ')+' 312,94'}/><polyline className="public-turnover-line" points={ownTurnoverPoints.map((p,i)=>{const max=Math.max(1,...ownTurnoverPoints.map(x=>Number(x.turnover_usd||0)));const x=8+(i*Math.max(1,304/(ownTurnoverPoints.length-1||1)));const y=94-(Number(p.turnover_usd||0)/max)*78;return x.toFixed(1)+','+y.toFixed(1)}).join(' ')}/></svg><div className="public-turnover-labels"><span>{ownTurnoverPoints[0]?.label||''}</span><span>{ownTurnoverPoints[ownTurnoverPoints.length-1]?.label||''}</span></div></>:<div className="public-turnover-empty">За этот период завершённых сделок нет</div>}</div>}
    <div className="clean-section-head"><div><span className="section-kicker">ACCOUNT & SECURITY</span><h2>Аккаунт и помощь</h2></div></div>
    <div className="profile-menu-list">
      <button onClick={()=>{setSupportMessage("");setSupportOpen(true)}}><span className="profile-menu-icon"><Headphones size={19}/></span><span><b>Поддержка ZENVEX</b><small>Связаться с командой</small></span><ChevronRight size={18}/></button>
      <button onClick={()=>setShowFaq(!showFaq)}><span className="profile-menu-icon"><CircleHelp size={19}/></span><span><b>Частые вопросы</b><small>Ответы о P2P-сделках</small></span><ChevronRight size={18}/></button>
      <button onClick={()=>showNotice('Перед сделкой сверяй имя получателя, реквизиты и сумму. Не сообщай коды и seed-фразы.')}><span className="profile-menu-icon"><ShieldCheck size={19}/></span><span><b>Безопасность</b><small>Правила защиты сделки</small></span><ChevronRight size={18}/></button>
      <button onClick={()=>showNotice('Уведомления приходят через Telegram-бота @ZENVEXagent.')}><span className="profile-menu-icon"><Bell size={19}/></span><span><b>Уведомления</b><small>Настройки Telegram</small></span><ChevronRight size={18}/></button>
    </div>
    <div className="official-bot-card"><span className="section-kicker">OFFICIAL TELEGRAM</span><b>@ZENVEXagent</b><p>Официальный бот и точка входа в Mini App.</p><a href="https://t.me/ZENVEXagent" target="_blank" rel="noreferrer">Открыть бота <ArrowRight size={15}/></a></div>
{showFaq&&<div className="inline-panel faq-panel"><b>Часто задаваемые вопросы</b><details className="faq-item"><summary>Как купить или продать USDT?</summary><p>Открой вкладку «Объявления», выбери направление и объявление. Нажми «Купить» или «Продать», укажи количество в пределах лимитов. После этого ордер появится во вкладке «Ордера».</p></details><details className="faq-item"><summary>Как создать своё объявление?</summary><p>Перейди в «Ордера», выбери «Покупаю USDT» или «Продаю USDT», укажи курс, минимальный и максимальный лимит, доступный объём и условия. Затем нажми «Опубликовать объявление».</p></details><details className="faq-item"><summary>Как удалить или приостановить объявление?</summary><p>Во вкладке «Ордера» найди своё объявление. Можно изменить его статус на «Пауза» или «Закрыть», либо удалить. Удалённое объявление исчезает с рынка, история ордеров сохраняется.</p></details><details className="faq-item"><summary>Что делать, если возник спор?</summary><p>Не подтверждай завершение, если расчёт не проверен. Напиши в поддержку через профиль и приложи номер ордера и описание ситуации. Не отправляй данные карты, коды или секретные фразы.</p></details></div>}{['admin','superadmin'].includes(authUser?.role||'')&&<div className="inline-panel admin-panel"><div className="admin-panel-heading"><span className="admin-panel-icon"><ShieldCheck size={20}/></span><div><span className="section-kicker">ZENVEX CONTROL CENTER</span><h2>Панель администратора</h2><p>Пользователи, безопасность, апелляции и поддержка — в одном месте.</p></div></div><div className="admin-toolbar"><button className="secondary-button" onClick={()=>Promise.all([apiRequest('/api/admin/users'),apiRequest('/api/admin/orders')]).then(([u,o])=>{setAdminUsers(u.users||[]);setAdminOrders(o.orders||[])}).catch(e=>showNotice('Админка: '+e.message))}>Загрузить пользователей и ордера</button><button className="secondary-button" onClick={()=>loadSupportInbox('')}>Открыть поддержку</button></div><div className="admin-overview admin-kpi-grid"><b>Пользователи: {adminUsers.length}</b><b>Ордеров: {adminOrders.length}</b><b>Оборот по завершённым: {money(adminUsers.reduce((s,u)=>s+Number(u.turnover_usdt||Number(u.turnover_rub||0)/90),0))} USDT</b></div><div className="admin-section-heading"><div><span className="section-kicker">ESCROW CONTROL</span><h3>Апелляции и споры</h3></div><span className="admin-section-count">{adminOrders.filter(o=>o.status==='disputed').length}</span></div><div className="admin-appeals-manager"><div className="list-heading"><b>Решение по спору</b><span>{adminOrders.filter(o=>o.status==='disputed').length} ОТКРЫТО</span></div><p>Пока спор открыт, зарезервированные USDT заморожены. Выбери сторону, в пользу которой принимается решение.</p>{adminOrders.filter(o=>o.status==='disputed').length?adminOrders.filter(o=>o.status==='disputed').map(o=><article className="admin-review-item admin-appeal-item" key={o.id}><div className="admin-review-item-head"><span><b>Ордер №{o.id}</b><small>Покупатель: {o.buyer_name||o.buyer_id} · Продавец: {o.seller_name||o.seller_id}</small><small>{money(Number(o.amount),4)} USDT · {money(Number(o.amount)*Number(o.price))} RUB</small></span><b className="order-state state-disputed">АПЕЛЛЯЦИЯ</b></div><small>Резерв: {o.escrow_status==='held'?'заморожен':'ошибка: резерв не удерживается'}</small><div className="admin-appeal-actions"><button className="secondary-button" disabled={adminAppealBusy!==null||o.escrow_status!=='held'} onClick={()=>void resolveAdminAppeal(o.id,'buyer')}>{adminAppealBusy===o.id?'Закрываем…':'В пользу покупателя'}</button><button className="secondary-button" disabled={adminAppealBusy!==null||o.escrow_status!=='held'} onClick={()=>void resolveAdminAppeal(o.id,'seller')}>В пользу продавца</button></div></article>):<div className="orders-empty-state">Открытых апелляций нет</div>}</div><div className="admin-section-heading"><div><span className="section-kicker">MEMBERS & PERMISSIONS</span><h3>Пользователи и доступы</h3><p>Роли, UID, статус участника и галочка мейкера.</p></div><span className="admin-section-count">{adminUsers.length}</span></div><div className="admin-users-list">{adminUsers.map(u=><div className="admin-user admin-user-expanded" key={u.telegram_id}><div className="admin-user-main"><b>{u.first_name||u.telegram_id} {u.role==='superadmin'?<button className="staff-badge staff-admin badge-trigger" onClick={()=>setBadgeInfo('admin')}>◆ ADMIN</button>:['admin','operator'].includes(u.role)?<button className="staff-badge staff-operator badge-trigger" onClick={()=>setBadgeInfo('team')}>◆ TEAM</button>:null} {(u.verified_maker_override||u.effective_verified_maker)&&<button className="verified-maker-badge badge-trigger" onClick={()=>setBadgeInfo('verified')}><VerifiedIcon/></button>}</b><span>{u.telegram_id} · UID {u.uid}</span><small>Оборот: {money(Number(u.turnover_usdt||Number(u.turnover_rub)/90))} USDT · Завершено: {u.completed_orders}</small><small>Статус: {u.effective_level||u.level_override||'Новичок'} · {u.level_override?'Назначен вручную':'Автоматически'}</small><small>Рефералы: {u.referrals} · Рейтинг: {Number(u.rating_average||0).toFixed(1)} ({u.rating_count})</small></div><div className="admin-user-controls"><select value={u.role} disabled={authUser?.role!=='superadmin'||u.role==='superadmin'} onChange={e=>apiRequest('/api/admin/users/'+u.telegram_id+'/role','POST',{role:e.target.value}).then(()=>{setAdminUsers(prev=>prev.map(x=>x.telegram_id===u.telegram_id?{...x,role:e.target.value}:x));showNotice('Роль обновлена')}).catch(err=>showNotice('Ошибка: '+err.message))}><option value="user">Пользователь</option><option value="operator">Сотрудник биржи (TEAM)</option><option value="admin">Старший сотрудник (TEAM)</option></select><select value={u.uid>=2&&u.uid<=10?'admin':'normal'} disabled={authUser?.role!=='superadmin'||u.role==='superadmin'} onChange={e=>apiRequest('/api/admin/users/'+u.telegram_id+'/admin-uid','POST',{assigned:e.target.value==='admin'}).then(r=>{setAdminUsers(prev=>prev.map(x=>x.telegram_id===u.telegram_id?{...x,uid:Number(r.uid)}:x));showNotice(e.target.value==='admin'?'Админский UID выдан: '+r.uid:'Админский UID отозван. Новый UID: '+r.uid)}).catch(err=>showNotice('Не удалось изменить UID: '+(err.message==='ADMIN_UID_POOL_FULL'?'Все админские UID 2–10 уже заняты':err.message)))}><option value="normal">Обычный UID</option><option value="admin">Админский UID (2–10)</option></select><select value={u.level_override||'auto'} disabled={authUser?.role!=='superadmin'} onChange={e=>apiRequest('/api/admin/users/'+u.telegram_id+'/level','POST',{level:e.target.value==='auto'?null:e.target.value}).then(()=>{setAdminUsers(prev=>prev.map(x=>x.telegram_id===u.telegram_id?{...x,level_override:e.target.value==='auto'?null:e.target.value}:x));showNotice('Статус обновлён')}).catch(err=>showNotice('Ошибка статуса: '+err.message))}><option value="auto">Автостатус</option><option value="Новичок">Новичок</option><option value="Опытный">Опытный</option><option value="Эксперт">Эксперт</option><option value="VIP">VIP</option></select><select value={u.verified_maker_override?'verified':'standard'} disabled={authUser?.role!=='superadmin'} onChange={e=>apiRequest('/api/admin/users/'+u.telegram_id+'/verified-maker','POST',{verified_maker:e.target.value==='verified'}).then(()=>{setAdminUsers(prev=>prev.map(x=>x.telegram_id===u.telegram_id?{...x,verified_maker_override:e.target.value==='verified'}:x));showNotice('Статус мейкера обновлён')}).catch(err=>showNotice('Ошибка статуса: '+err.message))}><option value="standard">Без галочки</option><option value="verified">✓ Проверенный мейкер</option></select></div></div>)}</div><div className="admin-review-manager">
      <div className="admin-section-heading"><div><span className="section-kicker">REPUTATION</span><h3>Управление отзывами</h3></div><span className="admin-section-count">{adminReviews.length}</span></div><div className="list-heading"><b>Отзывы пользователей</b><span>{adminReviews.length} ОТЗЫВОВ</span></div>
      <p>Выбери пользователя, чтобы посмотреть опубликованные отзывы и удалить конкретный комментарий.</p>
      <select className="market-input" value={adminReviewUserId} onChange={e=>{setAdminReviewUserId(e.target.value);setAdminReviewUser(null);setAdminReviews([])}}><option value="">Выбери пользователя</option>{adminUsers.map(u=><option key={u.telegram_id} value={u.telegram_id}>{u.first_name||'Пользователь'} · {u.telegram_id}</option>)}</select>
      <button className="secondary-button" disabled={!adminReviewUserId||adminReviewsLoading} onClick={()=>void loadAdminReviews()}>{adminReviewsLoading?'Загружаем…':'Показать отзывы'}</button>
      {adminReviewUser&&<div className="admin-review-user"><b>{adminReviewUser.first_name||'Пользователь'}</b><small>Telegram ID: {adminReviewUser.telegram_id}</small></div>}
      {adminReviews.map(review=><article className="admin-review-item" key={review.id}>
        <div className="admin-review-item-head"><span><b>{review.rater_name||'Участник'}</b><small>Ордер №{review.order_id} · {dateTime(new Date(review.created_at).getTime())}</small></span><b className="admin-review-stars">{'★'.repeat(Number(review.score))}</b></div>
        <p>{review.comment||'Без комментария'}</p>
        <button className="admin-review-delete" disabled={adminReviewDeleting!==null} onClick={()=>void deleteAdminReview(review)}>{adminReviewDeleting===review.id?'Удаляем…':'Удалить отзыв'}</button>
      </article>)}
      {adminReviewUser&&!adminReviews.length&&!adminReviewsLoading&&<div className="empty-state">У этого пользователя пока нет опубликованных отзывов.</div>}
    </div><div className="admin-section-heading"><div><span className="section-kicker">CUSTOMER CARE</span><h3>Поддержка · входящие</h3></div><span className="admin-section-count">{supportInbox.length}</span></div><div className="list-heading"><b>Диалоги</b><span>{supportInbox.length} ДИАЛОГОВ</span></div><div className="support-admin-tools"><input className="market-input" value={supportSearch} onChange={e=>setSupportSearch(e.target.value)} onKeyDown={e=>e.key==='Enter'&&loadSupportInbox()} placeholder="Telegram ID или имя"/><button className="secondary-button" onClick={()=>loadSupportInbox()} disabled={supportAdminLoading}>{supportAdminLoading?'Загрузка…':'Найти'}</button><button className="secondary-button" onClick={()=>loadSupportInbox('')}>Все</button></div><div className="support-inbox-list">{supportInbox.map(c=><button className={'support-conversation '+(supportTarget?.telegram_id===c.telegram_id?'selected':'')} key={c.telegram_id} onClick={()=>openSupportThread(c)}><span><b>{c.first_name||'Пользователь'}</b><small>ID: {c.telegram_id} · {c.message_count} сообщ.</small><small>{c.last_direction==='in'?'Входящее: ':'Ответ: '}{c.last_message}</small></span><ChevronRight size={16}/></button>)}{supportInbox.length===0&&<div className="empty-state">Загрузи входящие обращения или найди пользователя по ID или имени.</div>}</div>{supportTarget&&<div className="support-thread"><div className="support-thread-head"><b>Диалог: {supportTarget.first_name}</b><small>ID: {supportTarget.telegram_id}</small></div><div className="support-thread-messages">{supportThread.map(m=><div className={'support-bubble '+(m.direction==='out'?'out':'in')} key={m.id}><small>{m.direction==='out'?'Поддержка':'Пользователь'} · {dateTime(new Date(m.created_at).getTime())}</small><p>{m.message}</p></div>)}</div><textarea className="market-input" rows={3} value={supportReply} onChange={e=>setSupportReply(e.target.value)} placeholder="Напиши ответ пользователю…"/><button className="primary-button" disabled={!supportReply.trim()} onClick={sendSupportReply}>Ответить в Telegram</button><button className="secondary-button" onClick={()=>copy('/reply '+supportTarget.telegram_id+' ','Команду ответа')}>Скопировать команду для бота</button></div>}<div className="admin-section-heading"><div><span className="section-kicker">TRADE MONITOR</span><h3>Последние ордера</h3></div><span className="admin-section-count">{adminOrders.length}</span></div>{adminOrders.map(o=><div className="admin-order-row" key={o.id}><b>#{o.id} · {money(Number(o.amount))} USDT</b><span>{o.buyer_name||o.buyer_id} → {o.seller_name||o.seller_id}</span><small>{money(Number(o.price))} ₽ · {o.status} · {dateTime(new Date(o.created_at).getTime())}</small><select value={o.status} onChange={e=>apiRequest('/api/orders/'+o.id+'/status','POST',{status:e.target.value}).then(()=>apiRequest('/api/admin/orders')).then(r=>{setAdminOrders(r.orders||[]);showNotice('Статус ордера обновлён')}).catch(err=>showNotice('Ошибка ордера: '+err.message))}><option value="created">Создан</option><option value="accepted">В работе</option><option value="completed">Завершён</option><option value="cancelled">Отменён</option><option value="disputed">Спор</option></select></div>)}</div>}<div className="disclaimer-card"><LogOut size={18}/><p>Не вводи seed-фразы, пароли, данные банковских карт или другую платёжную информацию.</p></div></section>

  return <main className={"app-shell"+(walletInputFocused?" wallet-input-active":"")}><header className="topbar"><button className="brand brand-button" onClick={()=>setTab('Обмен')}><BrandMark variant={brandVariant} className="brand-logo-mark" size={44}/><span className="brand-wordmark"><b>ZENVEX</b><small>CRYPTO EXCHANGE</small></span></button><div className="top-actions"><span className="demo-pill"><span/> ONLINE</span><button className="icon-button" aria-label="Уведомления" onClick={()=>showNotice('Новых уведомлений нет')}><Bell size={18}/></button></div></header>
    {tab==='Обмен'&&(walletAction?renderWalletAction():renderExchange())}{tab==='Ордера'&&renderOrders()}{tab==='Объявления'&&renderMarket()}{tab==='Рефералы'&&renderReferrals()}{tab==='Профиль'&&renderProfile()}
    {!walletInputFocused&&<footer className="footer-note">ZENVEX <span>•</span> USDT / RUB</footer>}
    {!walletInputFocused&&<nav className="bottom-nav" aria-label="Основная навигация">{navItems.map(({label,icon:Icon})=><button key={label} className={tab===label?'active':''} aria-current={tab===label?'page':undefined} onClick={()=>{setTab(label);setWalletAction(null);setShowFaq(false)}}><Icon size={19}/><span>{label==='Объявления'?'P2P':label}</span></button>)}</nav>}


    {orderOffer&&createPortal(<div className="zenvex-modal-backdrop order-amount-backdrop" onClick={()=>setOrderOffer(null)}><section className="zenvex-order-amount-modal" onClick={e=>e.stopPropagation()}>
      <button className="zenvex-modal-close" onClick={()=>setOrderOffer(null)} aria-label="Закрыть"><X size={18}/></button>
      <span className="section-kicker">ZENVEX · P2P ORDER</span><h2>{orderOffer.side==='sell'?'Купить USDT':'Продать USDT'}</h2><p className="order-amount-subtitle">Предложение от {orderOffer.owner_name||'Участник ZENVEX'}</p>
      <div className="order-amount-rate"><span>Курс за 1 USDT</span><b>{money(Number(orderOffer.price),2)} RUB</b></div>
      <label className="order-amount-label">Сумма в RUB</label><input className="market-input order-rub-input" value={orderRubAmount} onChange={e=>setOrderRubAmount(e.target.value)} inputMode="decimal" placeholder="Введи сумму в рублях"/>
      <div className="order-amount-conversion"><span>Ты получишь / передашь</span><b>{Number(orderRubAmount.replace(',','.'))>0?money(Number((Number(orderRubAmount.replace(',','.'))/Number(orderOffer.price)).toFixed(6)),4)+' USDT':'— USDT'}</b></div>
      <p className="order-amount-limits">Лимиты: {money(Number(orderOffer.min_amount)*Number(orderOffer.price),0)} – {money(Math.min(Number(orderOffer.max_amount),Number(orderOffer.available_amount))*Number(orderOffer.price),0)} RUB · доступно {money(Number(orderOffer.available_amount),4)} USDT</p>
      <button className="primary-button" disabled={orderSubmitting||!orderRubAmount.trim()} onClick={submitServerOrder}>{orderSubmitting?'Создаём ордер…':'Создать ордер'} <ArrowRight size={16}/></button>
      <p className="order-detail-disclaimer">Создание ордера не означает оплату. Сумма и статус будут видны в карточке сделки.</p>
    </section></div>,document.body)}
    {selectedOrder&&<div className="zenvex-modal-backdrop order-detail-backdrop" onClick={()=>setSelectedOrder(null)}><section className="zenvex-order-detail order-chat-first" onClick={e=>e.stopPropagation()}>
      <div className="order-chat-topbar"><div className="order-chat-order-heading"><small>ZENVEX · P2P ORDER</small><b>Ордер №{selectedOrder.id}</b><em>{selectedOrder.status==='created'?'Ожидает принятия':selectedOrder.status==='accepted'?'Ожидает оплаты':selectedOrder.status==='paid'?(selectedOrder.cancel_requested_at?'Запрос отмены':'Ожидает перевода'):selectedOrder.status==='completed'?'Завершён':selectedOrder.status==='cancelled'?'Отменён':'Апелляция'}</em></div><button className="zenvex-modal-close order-chat-close" onClick={()=>setSelectedOrder(null)} aria-label="Закрыть"><X size={18}/></button></div><div className="order-detail-summary"><div><small>Сумма RUB</small><b>{money(Number(selectedOrder.amount)*Number(selectedOrder.price))} RUB</b></div><div><small>Курс</small><b>{money(Number(selectedOrder.price))} RUB</b></div><div><small>Количество</small><b>{money(Number(selectedOrder.amount),4)} USDT</b></div></div>
      <div className="order-detail-participants"><span>Контрагент</span><b>{selectedOrder.counterparty_name||'Контрагент'}</b></div>
      <div className="order-detail-timeline"><b>Статус сделки</b><p>{selectedOrder.status==='created'?'Ордер создан. Продавец должен принять заявку.':selectedOrder.status==='accepted'?'Ордер принят. Покупатель может отметить отправку оплаты.':selectedOrder.status==='paid'?'Покупатель отметил отправку оплаты. Ожидается перевод RUB и подтверждение получения продавцом. 45-минутный срок оплаты больше не действует.':selectedOrder.status==='completed'?'Сделка отмечена завершённой обеими сторонами.':selectedOrder.status==='cancelled'?'Ордер отменён.':'Открыта апелляция. Дождись ответа команды поддержки.'}</p></div>
      <div className="order-detail-actions">
        {selectedOrder.status==='created'&&selectedOrder.seller_id===authUser?.id&&<button className="order-action-primary" disabled={orderActionBusy} onClick={()=>performOrderAction('accept')}>Принять ордер</button>}
        {selectedOrder.status==='accepted'&&selectedOrder.buyer_id===authUser?.id&&<button className="order-action-primary" disabled={orderActionBusy} onClick={()=>performOrderAction('mark_paid')}>Я отправил оплату</button>}
        {selectedOrder.status==='paid'&&!selectedOrder.cancel_requested_at&&selectedOrder.seller_id===authUser?.id&&<button className="order-action-primary" disabled={orderActionBusy} onClick={()=>performOrderAction('complete')}>Подтвердить получение RUB</button>}
        {selectedOrder.status==='completed'&&!selectedOrder.rated_by_me&&<button className="order-action-primary" onClick={()=>{openRatingModal(selectedOrder)}}>Оставить отзыв о контрагенте ★</button>}{selectedOrder.status==='completed'&&selectedOrder.rated_by_me&&<p className="rating-sent">Ты уже оставил отзыв по этому ордеру ✓</p>}
        {['created','accepted'].includes(selectedOrder.status)&&selectedOrder.buyer_id===authUser?.id&&!selectedOrder.cancel_requested_at&&<button className="order-action-danger" disabled={orderActionBusy} onClick={()=>performOrderAction('cancel')}>Отменить ордер</button>}
        {['accepted','paid'].includes(selectedOrder.status)&&!selectedOrder.cancel_requested_at&&<button className="order-action-danger" disabled={orderActionBusy} onClick={()=>performOrderAction('cancel_request')}>Предложить отмену ордера</button>}
        {['accepted','paid'].includes(selectedOrder.status)&&selectedOrder.cancel_requested_at&&<div className="order-detail-timeline"><b>{selectedOrder.cancel_requested_by===authUser?.id?'Запрос на отмену отправлен':'Контрагент запросил отмену'}</b><p>{selectedOrder.cancel_requested_by===authUser?.id?'Ожидаем ответ второй стороны.':'Подтверди отмену, если согласен, или отклони запрос — тогда сделка продолжится.'}</p><p><strong>Автоотмена через {(()=>{const left=Math.max(0,new Date(selectedOrder.cancel_request_expires_at||'').getTime()-orderClockNow);const h=Math.floor(left/3600000),m=Math.floor((left%3600000)/60000),s=Math.floor((left%60000)/1000);return h+'ч '+m+'м '+s+'с'})()}</strong></p>{selectedOrder.cancel_requested_by!==authUser?.id&&<div className="order-detail-actions"><button className="order-action-primary" disabled={orderActionBusy} onClick={()=>performOrderAction('cancel_approve')}>Принять отмену</button><button className="order-action-quiet" disabled={orderActionBusy} onClick={()=>performOrderAction('cancel_reject')}>Отказаться от отмены</button></div>}</div>}
        {['created','accepted','paid'].includes(selectedOrder.status)&&<button className="order-action-quiet" disabled={orderActionBusy} onClick={()=>performOrderAction('appeal')}>Подать апелляцию</button>}{selectedOrder.status==='disputed'&&selectedOrder.appeal_opened_by===authUser?.id&&<button className="order-action-primary appeal-close-own" disabled={orderActionBusy} onClick={()=>performOrderAction('appeal_close')}>Закрыть мою апелляцию · Продолжить ордер</button>}{selectedOrder.status==='disputed'&&authUser?.role==='superadmin'&&<div className="admin-appeal-actions order-appeal-resolution"><button className="order-action-primary" disabled={orderActionBusy} onClick={()=>void resumeAdminAppeal(selectedOrder.id)}>Вернуть в работу</button><button className="order-action-danger" disabled={adminAppealBusy!==null} onClick={()=>void resolveAdminAppeal(selectedOrder.id,'buyer')}>Решить в пользу покупателя</button><button className="order-action-danger" disabled={adminAppealBusy!==null} onClick={()=>void resolveAdminAppeal(selectedOrder.id,'seller')}>Решить в пользу продавца</button></div>}
      </div>
      <div className="order-detail-chat"><div className="order-chat-heading"><b>Чат сделки</b><span>Только участники ордера</span></div><div className="order-chat-messages">{orderMessages.length===0?<div className="order-chat-empty">Сообщений пока нет. Напиши контрагенту здесь.</div>:orderMessages.map(m=><div className={'order-chat-message '+(m.sender_id===authUser?.id?'mine':'theirs')} key={m.id}><small>{m.sender_id===authUser?.id?'Вы':'Контрагент'} · {dateTime(new Date(m.created_at).getTime())}</small><p>{m.message}</p></div>)}</div><div className="order-chat-compose"><input value={orderMessageDraft} onChange={e=>setOrderMessageDraft(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();void sendOrderMessage()}}} maxLength={2000} placeholder="Сообщение контрагенту…"/><button onClick={()=>void sendOrderMessage()} disabled={orderChatSending||!orderMessageDraft.trim()}><ArrowRight size={18}/></button></div></div>
      <p className="order-detail-disclaimer">Подтверждай получение оплаты только после фактического зачисления средств на свой счёт.</p>
    </section></div>}
    {publicProfile&&createPortal(<div className="zenvex-modal-backdrop public-profile-backdrop" onClick={()=>setPublicProfile(null)}><section className="zenvex-profile-modal public-profile-modal" onClick={e=>e.stopPropagation()}><button className="zenvex-modal-close" onClick={()=>setPublicProfile(null)} aria-label="Закрыть"><X size={18}/></button>{publicProfile.loading||profileLoading?<div className="empty-state">Загружаем профиль…</div>:publicProfile.error?<div className="empty-state">{publicProfile.error}</div>:<><div className="public-profile-head"><div className="profile-avatar-large">{(publicProfile.first_name||'U').slice(0,1).toUpperCase()}</div><div className="public-profile-identity"><span className="section-kicker">ZENVEX MEMBER</span><h2 className="public-profile-name">{publicProfile.first_name||'Участник'}{publicProfile.verified_maker&&<button className="verified-maker-icon badge-trigger" title="Проверенный мейкер" aria-label="Проверенный мейкер" onClick={()=>setBadgeInfo('verified')}><VerifiedIcon size={18}/></button>}{publicProfile.role==='superadmin'&&<button className="staff-badge staff-admin badge-trigger" onClick={()=>setBadgeInfo('admin')}><AdminIcon/> ADMIN</button>}{['admin','operator'].includes(publicProfile.role)&&<button className="staff-badge staff-operator badge-trigger" onClick={()=>setBadgeInfo('team')}>◆ TEAM</button>}</h2><p>Участник ZENVEX</p></div></div><div className="profile-rank-card"><div><span className="section-kicker">СТАТУС УЧАСТНИКА</span><b>{publicProfile.level}</b></div></div><div className="profile-kpi-grid"><button type="button" className="public-turnover-kpi" onClick={()=>{const el=document.getElementById('public-turnover-chart');el?.scrollIntoView({behavior:'smooth',block:'center'})}}><small>ОБОРОТ · USD</small><b>{money(Number(publicProfile.turnover_usdt||0))} $</b><span>Нажми, чтобы открыть график</span></button><div><small>ЗАВЕРШЕНО</small><b>{publicProfile.completed_orders}</b></div><div><small>РЕЙТИНГ</small><b>{publicProfile.rating_count?Number(publicProfile.rating_average).toFixed(1)+' ★':'—'}</b></div><div><small>АКТИВНЫЕ ПАРТНЁРЫ</small><b>{publicProfile.active_referrals}</b></div></div><div className="public-turnover-chart" id="public-turnover-chart"><div className="public-turnover-heading"><div><span className="section-kicker">TRADE ACTIVITY</span><h3>Оборот за период</h3></div><b>{money(publicProfileTurnover.reduce((sum,p)=>sum+Number(p.turnover_usd||0),0))} $</b></div><div className="public-turnover-periods">{[1,7,14,30].map(days=><button type="button" key={days} className={publicProfilePeriod===days?'active':''} onClick={()=>{setPublicProfilePeriod(days);if(publicProfile.telegram_id)void loadPublicProfileTurnover(publicProfile.telegram_id,days)}}>{days===1?'1 день':days+' дней'}</button>)}</div>{publicProfileTurnoverLoading?<div className="public-turnover-empty">Загружаем график…</div>:publicProfileTurnover.length?<><svg className="public-turnover-svg" viewBox="0 0 320 112" role="img" aria-label="График оборота в долларах"><line x1="8" y1="94" x2="312" y2="94"/><line x1="8" y1="54" x2="312" y2="54"/><line x1="8" y1="14" x2="312" y2="14"/><polyline className="public-turnover-area" points={'8,94 '+publicProfileTurnover.map((p,i)=>{const max=Math.max(1,...publicProfileTurnover.map(x=>Number(x.turnover_usd||0)));const x=8+(i*Math.max(1,304/(publicProfileTurnover.length-1||1)));const y=94-(Number(p.turnover_usd||0)/max)*78;return x.toFixed(1)+','+y.toFixed(1)}).join(' ')+' 312,94'}/><polyline className="public-turnover-line" points={publicProfileTurnover.map((p,i)=>{const max=Math.max(1,...publicProfileTurnover.map(x=>Number(x.turnover_usd||0)));const x=8+(i*Math.max(1,304/(publicProfileTurnover.length-1||1)));const y=94-(Number(p.turnover_usd||0)/max)*78;return x.toFixed(1)+','+y.toFixed(1)}).join(' ')}/></svg><div className="public-turnover-labels"><span>{publicProfileTurnover[0]?.label||''}</span><span>{publicProfileTurnover[publicProfileTurnover.length-1]?.label||''}</span></div></>:<div className="public-turnover-empty">За этот период завершённых сделок нет</div>}</div><div className="public-profile-reviews"><h3>Отзывы участников</h3>{(publicProfile.reviews||[]).length?publicProfile.reviews.map((r:any)=><article className="public-review" key={r.order_id+'-'+r.created_at}><div><b>{r.rater_name||'Участник'}</b><span>{'★'.repeat(Number(r.score))}</span></div><small>Ордер №{r.order_id} · {dateTime(new Date(r.created_at).getTime())}</small>{r.comment&&<p>{r.comment}</p>}</article>):<p className="public-reviews-empty">Пока нет отзывов</p>}</div><div className="public-profile-footer">Участник ZENVEX · профиль открыт из P2P-сделки</div></>}</section></div>,document.body)}
    {ownReviewsOpen&&createPortal(<div className="zenvex-modal-backdrop" onClick={()=>setOwnReviewsOpen(false)}><section className="zenvex-profile-modal own-reviews-modal" onClick={e=>e.stopPropagation()}><button className="zenvex-modal-close" onClick={()=>setOwnReviewsOpen(false)} aria-label="Закрыть"><X size={18}/></button><span className="section-kicker">ZENVEX · YOUR REPUTATION</span><h2>Мой рейтинг</h2><div className="own-reviews-summary"><b>{profileStats.rating_count?Number(profileStats.rating_average).toFixed(1)+' ★':'—'}</b><span>{profileStats.rating_count} {profileStats.rating_count===1?'отзыв':profileStats.rating_count>=2&&profileStats.rating_count<=4?'отзыва':'отзывов'}</span></div><div className="public-profile-reviews"><h3>Отзывы участников</h3>{ownReviewsLoading?<div className="empty-state">Загружаем отзывы…</div>:ownReviews.length?ownReviews.map(review=><article className="public-review" key={review.id}><div><b>{review.rater_name||'Участник'}</b><span>{'★'.repeat(Number(review.score))}</span></div><small>Ордер №{review.order_id} · {dateTime(new Date(review.created_at).getTime())}</small>{review.comment&&<p>{review.comment}</p>}</article>):<p className="public-reviews-empty">Пока нет отзывов</p>}</div></section></div>,document.body)}
    {walletContactsOpen&&createPortal(<div className="zenvex-modal-backdrop wallet-contacts-backdrop" onClick={()=>setWalletContactsOpen(false)}><section className="zenvex-profile-modal wallet-contacts-modal" onClick={e=>e.stopPropagation()}><button className="zenvex-modal-close" onClick={()=>setWalletContactsOpen(false)} aria-label="Закрыть"><X size={18}/></button><span className="section-kicker">ZENVEX · ADDRESS BOOK</span><h2>Доверенные UID</h2><p className="order-amount-subtitle">Сохрани UID получателей, которым доверяешь. Выбери запись — UID автоматически подставится в форму перевода.</p>{walletContactsLoading?<div className="empty-state">Загружаем адресную книгу…</div>:walletContacts.length===0?<div className="wallet-contacts-empty"><BookUser size={28}/><b>Адресная книга пока пуста</b><span>Введи UID получателя и нажми «Добавить UID в доверенные».</span></div>:<div className="wallet-contacts-list">{walletContacts.map(contact=><div className="wallet-contact-item" key={contact.uid}><button type="button" className="wallet-contact-select" onClick={()=>{setWalletTransferUid(String(contact.uid));setWalletContactsOpen(false);showNotice('UID '+contact.uid+' выбран')}}><span className="wallet-contact-avatar">{(contact.first_name||'U').slice(0,1).toUpperCase()}</span><span><b>{contact.first_name||'Пользователь ZENVEX'}</b><small>UID {contact.uid} · найден в ZENVEX</small></span><Check size={17}/></button><button type="button" className="wallet-contact-remove" onClick={()=>void removeWalletContact(contact.uid)} aria-label="Удалить UID"><X size={16}/></button></div>)}</div>}<div className="wallet-contacts-foot"><ShieldCheck size={15}/> Адресная книга личная. Всегда проверяй UID и сумму перед отправкой.</div></section></div>,document.body)}
    {ratingOrder&&createPortal(<div className="zenvex-modal-backdrop rating-modal-backdrop" onClick={()=>!ratingBusy&&setRatingOrder(null)}><section className="zenvex-order-amount-modal rating-modal" onClick={e=>e.stopPropagation()}><button className="zenvex-modal-close" onClick={()=>setRatingOrder(null)} aria-label="Закрыть"><X size={18}/></button><span className="section-kicker">ZENVEX · TRADE REVIEW</span><h2>Оценить сделку №{ratingOrder.id}</h2><p className="order-amount-subtitle">Отзыв можно оставить только после успешного завершения сделки. Каждый участник оценивает контрагента отдельно.</p><div className="rating-score-picker">{[1,2,3,4,5].map(n=><button type="button" key={n} className={ratingScore>=n?'active':''} onClick={()=>setRatingScore(n)}>★</button>)}</div><textarea className="market-input" rows={4} maxLength={500} value={ratingComment} onChange={e=>setRatingComment(e.target.value)} placeholder="Расскажи о своём опыте (необязательно)…"/><label className="rating-anonymous-toggle"><span className="rating-anonymous-copy"><b>Оставить анонимно</b><small>В профиле будет показано «Анонимный пользователь»</small></span><input type="checkbox" checked={ratingAnonymous} onChange={e=>setRatingAnonymous(e.target.checked)}/><span className="rating-toggle-track"/></label><button className="primary-button" disabled={ratingBusy} onClick={()=>void submitOrderRating()}>{ratingBusy?'Отправляем…':'Опубликовать отзыв'} <ArrowRight size={16}/></button></section></div>,document.body)}
    {badgeInfo&&createPortal(<div className="zenvex-modal-backdrop badge-modal-backdrop" onClick={()=>setBadgeInfo(null)}><section className="zenvex-badge-modal" onClick={e=>e.stopPropagation()}><button className="zenvex-modal-close" onClick={()=>setBadgeInfo(null)} aria-label="Закрыть"><X size={18}/></button><div className={'badge-modal-icon '+(badgeInfo==='verified'?'verified':'admin')}>{badgeInfo==='verified'?<VerifiedIcon size={34}/>:badgeInfo==='admin'?<AdminIcon size={34}/>:<ShieldCheck size={34}/>}</div><span className="section-kicker">ZENVEX ACCOUNT BADGE</span><h2>{badgeInfo==='verified'?'Проверенный мейкер':badgeInfo==='admin'?'Главный администратор ZENVEX':'Команда ZENVEX'}</h2><p>{badgeInfo==='verified'?'Галочка означает, что участник — проверенный мейкер ZENVEX. Она подтверждает статус участника партнёрской программы и может быть выдана главным администратором вручную либо получена автоматически по условиям программы.':' '}{badgeInfo==='admin'?'Значок ADMIN принадлежит главному администратору биржи — владельцу проекта. Это главный управляющий аккаунт, а не обычная роль сотрудника.':''}{badgeInfo==='team'?'Значок TEAM означает, что пользователь — сотрудник биржи ZENVEX. Это член команды поддержки или операционной команды, а не главный администратор и не проверенный мейкер.':''}</p><button className="secondary-button" onClick={()=>setBadgeInfo(null)}>Понятно</button></section></div>,document.body)}
    {supportOpen&&tab==='Профиль'&&<div className="zenvex-modal-backdrop support-modal-backdrop" onClick={()=>setSupportOpen(false)}><section className="zenvex-order-amount-modal support-modal" onClick={e=>e.stopPropagation()}><button className="zenvex-modal-close" onClick={()=>setSupportOpen(false)} aria-label="Закрыть"><X size={18}/></button><span className="section-kicker">ZENVEX · ONLINE SUPPORT</span><h2>Поддержка онлайн</h2><p className="order-amount-subtitle">Опиши вопрос — обращение попадёт команде поддержки.</p><textarea className="market-input support-message-input" rows={5} autoFocus value={supportMessage} onChange={e=>setSupportMessage(e.target.value)} placeholder="Напиши сообщение..."/><button className="primary-button support-send-button" disabled={supportSending} onClick={sendSupport}>{supportSending?'Отправляем…':'Отправить обращение'} <ArrowRight size={16}/></button></section></div>}
    {notice&&<div className="toast-panel" role="status"><Check size={15}/>{notice}</div>}
  </main>
}
export default App
+walletTotalBalance.toFixed(2)+' USD':'ТЕСТОВЫЙ БАЛАНС · ≈ </div><div className="home-wallet-token" aria-label="Tether USD"><svg viewBox="0 0 64 64" role="img" aria-hidden="true"><circle cx="32" cy="32" r="27" fill="#26A17B"/><path fill="#fff" d="M14 15h36v7H35.5v13h-7V22H14z"/><path fill="#fff" d="M28.5 36h7v13h-7z"/><ellipse cx="32" cy="35" rx="18" ry="5.2" fill="none" stroke="#fff" strokeWidth="2.8"/></svg></div></div>
        <div className="home-wallet-stats"><div><small>ДОСТУПНО</small><b>{walletBalance.toFixed(2)} USDT</b></div><div><small>В ОРДЕРАХ</small><b>{walletInOrders.toFixed(2)} USDT</b></div></div>
        <div className="home-wallet-actions">
          <button type="button" className="p2p-wallet-button deposit" onClick={()=>{setWalletAmount('');setTronDepositSaved(null);setTronDeposits([]);setWalletAction('deposit');void loadTronDeposit()}}><ArrowDownToLine size={19}/><span><b>Депозит</b><small>Пополнить USDT</small></span><ChevronRight size={17}/></button>
          {!walletLedgerMode&&<button type="button" className="p2p-wallet-button withdraw" onClick={()=>{setWalletAmount('10');setWalletAction('withdraw')}}><ArrowUpFromLine size={19}/><span><b>Вывод</b><small>Вывести USDT</small></span><ChevronRight size={17}/></button>}
          <button type="button" className="p2p-wallet-button transfer" style={{gridColumn:'1 / -1'}} onClick={()=>{setWalletAmount('');setWalletTransferUid('');setWalletAction('transfer')}}><ArrowDownUp size={19}/><span><b>Внутренний перевод</b><small>По уникальному UID</small></span><ChevronRight size={17}/></button>
        </div>
        <div className="home-wallet-foot"><ShieldCheck size={14}/> {walletLedgerMode?'ВНУТРЕННИЙ РЕЕСТР USDT · TRON TRC20':'ТЕСТОВЫЙ РЕЖИМ · БЕЗ РЕАЛЬНЫХ ПЕРЕВОДОВ'}</div>
      </section>
      <div className="p2p-home-hero p2p-home-hero-clean">
        <div className="p2p-clean-kicker"><span className="p2p-live-dot"/> P2P MARKET <span className="p2p-clean-line"/></div>
        <div className="p2p-clean-title">
          <span className="p2p-clean-overline">ОБМЕН КРИПТОВАЛЮТЫ</span>
          <h1>ТВОИ УСЛОВИЯ.<br/><em>ТВОЯ СДЕЛКА.</em></h1>
          <p>Покупай и продавай USDT напрямую — выбирай курс и подходящее объявление.</p>
        </div>
        <div className="p2p-clean-pair">
          <span className="p2p-clean-currency"><b>₽</b><span>RUB</span></span>
          <span className="p2p-clean-swap" aria-label="обмен"><ArrowDownUp size={20}/></span>
          <span className="p2p-clean-currency"><b>₮</b><span>USDT</span></span>
          <span className="p2p-clean-network">TRON NETWORK · TRC20</span>
        </div>
        <div className="p2p-clean-bottom"><span>ПРЯМЫЕ СДЕЛКИ</span><span>ПРОЗРАЧНЫЕ УСЛОВИЯ</span><span>КОНТРОЛЬ ОРДЕРА</span></div>
      </div>
      <section className="p2p-trust-panel p2p-benefits-panel">
        <div className="p2p-trust-heading"><span className="section-kicker">ZENVEX P2P</span><b>Торговля без лишнего шума</b><small>Всё важное для работы с объявлениями и сделками — в одном пространстве.</small></div>
        <div className="p2p-trust-grid">
          <article><span className="p2p-trust-icon"><ArrowDownUp size={19}/></span><b>Прямой обмен</b><small>Общайся и заключай сделки напрямую с другими участниками</small></article>
          <article><span className="p2p-trust-icon"><ShieldCheck size={19}/></span><b>Контроль сделки</b><small>Сам выбирай курс, сумму и условия каждого объявления</small></article>
          <article><span className="p2p-trust-icon"><Headphones size={19}/></span><b>Поддержка</b><small>Поддержка рядом, когда нужна помощь с работой платформы</small></article>
        </div>
        <div className="p2p-trust-note"><ShieldCheck size={13}/> Не передавай коды Telegram и проверяй поступление средств перед подтверждением сделки.</div>
      </section>
      <div className="p2p-home-actions">
        <button className="p2p-home-action p2p-home-buy" onClick={()=>{setMarketSide('sell');setTab('Объявления')}}><span className="p2p-action-index">01 / BUY</span><span className="p2p-action-main"><b>Купить USDT</b><ArrowRight size={20}/></span><small>Выбрать объявление продавца</small></button>
        <button className="p2p-home-action p2p-home-sell" onClick={()=>{setMarketSide('buy');setTab('Объявления')}}><span className="p2p-action-index">02 / SELL</span><span className="p2p-action-main"><b>Продать USDT</b><ArrowRight size={20}/></span><small>Найти покупателя и условия</small></button>
      </div>
      <div className="p2p-home-section-head"><div><span className="section-kicker">ОБМЕН МЕЖДУ УЧАСТНИКАМИ</span><h2>P2P-объявления</h2></div><button className="text-link" onClick={()=>setTab('Объявления')}>Все P2P <ArrowRight size={15}/></button></div>
      <div className="p2p-home-offers">
        {offers.slice(0,4).map((offer,i)=><article className="p2p-home-offer" key={offer.id} style={{animationDelay:(i*80)+'ms'}}>
          <div className="p2p-home-offer-user"><span className="p2p-home-avatar">{(offer.owner_name||'Z').slice(0,1).toUpperCase()}</span><div><button className="profile-name-link" onClick={()=>openPublicProfile(offer.owner_id)}>{offer.owner_name||'Участник ZENVEX'}</button><small>{offer.owner_role==='superadmin'&&<button className="staff-badge staff-admin badge-trigger" onClick={()=>setBadgeInfo('admin')}><AdminIcon/> ADMIN</button>}{(offer.owner_role==='admin'||offer.owner_role==='operator')&&<button className="staff-badge staff-operator badge-trigger" onClick={()=>setBadgeInfo('team')}>◆ TEAM</button>}{offer.verified_maker&&<button className="verified-maker-icon badge-trigger" title="Проверенный мейкер" aria-label="Проверенный мейкер" onClick={()=>setBadgeInfo('verified')}><VerifiedIcon size={18}/></button>}{offer.owner_role==='user'&&!offer.verified_maker?'P2P участник':null}</small></div></div>
          <div className="p2p-home-rate"><b>{money(Number(offer.price))} ₽</b><small>за 1 USDT</small></div>
          <div className="p2p-home-limits"><span>Лимит сделки <b>{money(Number(offer.min_amount)*Number(offer.price),0)}–{money(Number(offer.max_amount)*Number(offer.price),0)} RUB</b></span><span>Доступно <b>{money(Number(offer.available_amount),4)} USDT</b></span></div>
          {offer.terms&&<div className="offer-terms-visible"><small>ОПИСАНИЕ</small><p>{offer.terms}</p></div>}
          <button onClick={()=>createServerOrder(offer)}>{offer.side==='sell'?'Купить USDT':'Продать USDT'} <ArrowRight size={15}/></button>
        </article>)}
      </div>
      <div className="p2p-home-shortcuts"><button onClick={()=>setTab('Ордера')}><ClipboardList size={18}/><span><b>Мои ордера</b><small>{serverOrders.length} сделок и заявок</small></span><ChevronRight size={17}/></button><button onClick={()=>setTab('Рефералы')}><Users size={18}/><span><b>Партнёрская программа</b><small>{referralCount} приглашённых</small></span><ChevronRight size={17}/></button></div>
      <section className="zenvex-home-faq">
        <div className="zenvex-section-label"><span>HELP CENTER / 04</span><i>ANSWERS</i></div>
        <h2>Частые вопросы</h2>
        <p className="zenvex-faq-intro">Коротко о том, как устроена торговля на ZENVEX.</p>
        <details className="zenvex-faq-item"><summary>Как начать торговать?</summary><p>Открой «Объявления», выбери покупку или продажу USDT, сравни курс и лимиты. Выбери подходящее предложение и создай ордер.</p></details>
        <details className="zenvex-faq-item"><summary>Как разместить своё объявление?</summary><p>Перейди в раздел «Ордера» и открой создание объявления. Укажи направление, курс, лимиты, доступный объём и условия для контрагента.</p></details>
        <details className="zenvex-faq-item"><summary>Как проходит сделка?</summary><p>После создания ордера следуй его статусам, общайся с контрагентом во встроенном чате и подтверждай действия только после самостоятельной проверки оплаты.</p></details>
        <details className="zenvex-faq-item"><summary>Платформа хранит мои деньги?</summary><p>Да. Средства по сделке хранятся в ордере на бирже до её завершения. После выполнения условий сделки средства переводятся получателю.</p></details>
        <details className="zenvex-faq-item"><summary>Что делать, если возник спор?</summary><p>Открой нужный ордер и используй доступное действие апелляции. Сохрани подтверждения и переписку по сделке.</p></details>
        <div className="zenvex-faq-support"><span><Headphones size={18}/></span><div><b>Нужна помощь?</b><small>Онлайн-поддержка прямо на сайте</small></div><button type="button" onClick={()=>{setTab("Профиль");setSupportMessage("");setSupportOpen(true)}}>Написать <ArrowRight size={15}/></button></div>
      </section>
    </section>
  }
  const resumeAdminAppeal=async(orderId:number)=>{
    if(orderActionBusy)return
    if(!window.confirm('Вернуть ордер №'+orderId+' в работу? Резерв останется замороженным до завершения сделки.'))return
    setOrderActionBusy(true)
    try{
      const result=await apiRequest('/api/admin/orders/'+orderId+'/resume','POST',{})
      const [orders,users,myOrders]=await Promise.all([apiRequest('/api/admin/orders'),apiRequest('/api/admin/users'),apiRequest('/api/orders')])
      setAdminOrders(orders.orders||[]);setAdminUsers(users.users||[]);setServerOrders(myOrders.orders||[])
      setSelectedOrder((myOrders.orders||[]).find((o:ServerOrder)=>o.id===orderId)||result.order)
      setOrderDetailsExpanded(false)
      showNotice('Ордер №'+orderId+' возвращён в работу. Резерв сохранён.')
    }catch(error:any){showNotice('Не удалось вернуть ордер: '+(error?.message||'ошибка'))}
    finally{setOrderActionBusy(false)}
  }
  const resolveAdminAppeal=async(orderId:number,winner:'buyer'|'seller')=>{
    if(adminAppealBusy!==null)return
    const side=winner==='buyer'?'покупателя':'продавца'
    if(!window.confirm('Закрыть апелляцию по ордеру №'+orderId+' в пользу '+side+'? Средства будут перечислены согласно решению.'))return
    setAdminAppealBusy(orderId)
    try{
      await apiRequest('/api/admin/orders/'+orderId+'/resolve','POST',{winner})
      const [orders,users,myOrders]=await Promise.all([apiRequest('/api/admin/orders'),apiRequest('/api/admin/users'),apiRequest('/api/orders')])
      setAdminOrders(orders.orders||[])
      setAdminUsers(users.users||[])
      setServerOrders(myOrders.orders||[])
      if(selectedOrder?.id===orderId)setSelectedOrder(null)
      showNotice('Апелляция №'+orderId+' закрыта в пользу '+side)
    }catch(error:any){showNotice('Не удалось закрыть апелляцию: '+(error?.message||'ошибка'))}
    finally{setAdminAppealBusy(null)}
  }
  const renderOrders = () => <section className="page-section orders-page bybit-page">
    <div className="page-heading"><span className="section-kicker">ZENVEX · P2P DESK</span><h1>Ордера<span>.</span></h1><p>Все твои сделки, сообщения и статусы в одном месте.</p></div>


    <div className="orders-tabs bybit-status-tabs"><button className={orderFilter==='open'?'active':''} onClick={()=>setOrderFilter('open')}>Открытые <i>{serverOrders.filter(o=>['created','accepted','paid'].includes(o.status)).length}</i></button><button className={orderFilter==='completed'?'active':''} onClick={()=>setOrderFilter('completed')}>Завершённые <i>{serverOrders.filter(o=>['completed','cancelled'].includes(o.status)).length}</i></button><button className={orderFilter==='appeals'?'active':''} onClick={()=>setOrderFilter('appeals')}>На апелляции <i>{serverOrders.filter(o=>o.status==='disputed').length}</i></button></div>
    {visibleOrders.length>0?<div className="order-list bybit-order-list">{visibleOrders.map(o=>{
      const isBuyer=o.buyer_id===authUser?.id
      const nick=o.counterparty_name||'Контрагент'
      const statusText=o.status==='created'?'Ожидает принятия':o.status==='accepted'?'Ожидает оплаты':o.status==='paid'?'Ожидает перевода':o.status==='completed'?'Завершён':o.status==='cancelled'?'Отменён':'На апелляции'
      return <article className="bybit-order bybit-order-row" key={o.id} onClick={()=>openOrder(o)}>
        <div className="bybit-order-title"><b className={isBuyer?'order-buy-label':'order-sell-label'}>{isBuyer?'Покупка':'Продажа'} USDT</b><span className={'order-state state-'+o.status}>{statusText}</span></div>
        <div className="bybit-order-values"><div><small>Сумма RUB</small><b>{money(Number(o.amount)*Number(o.price))} RUB</b></div><div><small>Цена</small><b>{money(Number(o.price))} RUB</b></div><div><small>Количество USDT</small><b>{money(Number(o.amount),4)} USDT</b></div></div>
        <div className="bybit-order-meta"><span>Ордер №{o.id}</span><span className="order-counterparty">{nick}</span><time>{dateTime(new Date(o.created_at).getTime())}</time></div>
        <div className="order-card-actions"><button className="order-card-profile" onClick={e=>{e.stopPropagation();void openPublicProfile(o.counterparty_id)}}>Профиль</button>{o.status==='completed'&&!o.rated_by_me&&<button className="order-card-review" onClick={e=>{e.stopPropagation();openRatingModal(o)}} onPointerUp={e=>{e.stopPropagation();openRatingModal(o)}}>Оставить отзыв ★</button>}{o.status==='completed'&&o.rated_by_me&&<button type="button" className="order-card-review order-card-review-done" disabled>Отзыв оставлен ✓</button>}<button className="order-open-button" onClick={e=>{e.stopPropagation();void openOrder(o)}}>Открыть ордер <ChevronRight size={14}/></button></div>
      </article>
    })}</div>:<div className="orders-empty-state">{orderFilter==='open'?'Пока нет открытых ордеров':orderFilter==='completed'?'Завершённых и отменённых ордеров пока нет':'Апелляций пока нет'}</div>}
    <div className="home-info-note"><ShieldCheck size={17}/><span>Чат доступен только участникам сделки. Не переходи в сторонние мессенджеры и не сообщай коды Telegram.</span></div>
    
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
    <div className="orders-tabs bybit-status-tabs market-workspace-tabs"><button className={offerManagerTab==='market'?'active':''} onClick={()=>setOfferManagerTab('market')}>P2P-рынок</button><button className={offerManagerTab==='open'?'active':''} onClick={()=>setOfferManagerTab('open')}>Объявления</button></div>
    {offerManagerTab==='market'&&<>

    <input className="market-search-input" value={marketSearch} onChange={e=>setMarketSearch(e.target.value)} placeholder="Поиск по имени, условиям объявления…"/>
    <div className="p2p-market-tabs"><button className={marketSide==='sell'?'active':''} onClick={()=>setMarketSide('sell')}>Покупка</button><button className={marketSide==='buy'?'active':''} onClick={()=>setMarketSide('buy')}>Продажа</button></div>
    <div className="bybit-market-filters"><label>Сумма RUB<input className="market-input" inputMode="decimal" value={marketAmountFilter} onChange={e=>setMarketAmountFilter(e.target.value)} placeholder="Любая сумма"/></label><label>Сортировка<select className="market-input" value={marketSort} onChange={e=>setMarketSort(e.target.value as 'price'|'orders')}><option value="price">По цене</option><option value="orders">По числу сделок</option></select></label></div>
    <div className="market-list-heading"><b>{marketSide==='sell'?'Купить USDT':marketSide==='buy'?'Продать USDT':'Все предложения'}</b><span>{visibleOffers.length} объявлений</span></div>
    {marketLoading?<div className="empty-state">Загружаем P2P-объявления…</div>:<div className="bybit-market-list">{visibleOffers.map(o=><article className="bybit-maker-card zenvex-maker-card" key={o.id}>
       <div className="maker-card-head"><div className="bybit-maker-identity"><span className="bybit-maker-avatar">{(o.owner_name||'U').slice(0,1).toUpperCase()}</span><div className="maker-identity-copy"><b>{o.owner_name||'Участник ZENVEX'}</b><small>{o.owner_total_orders||0} сделок <i>·</i> {o.owner_completion_rate||0}% завершено <i>·</i> ★ {Number(o.owner_rating||0)>0?Number(o.owner_rating).toFixed(1):'—'}</small></div>{o.verified_maker&&<button className="verified-maker-icon badge-trigger" onClick={()=>setBadgeInfo('verified')} title="Проверенный мейкер"><VerifiedIcon size={16}/></button>}{o.owner_role==='superadmin'&&<button className="staff-badge staff-admin badge-trigger" onClick={()=>setBadgeInfo('admin')}><AdminIcon/> ADMIN</button>}{['admin','operator'].includes(o.owner_role||'')&&<button className="staff-badge staff-operator badge-trigger" onClick={()=>setBadgeInfo('team')}>◆ TEAM</button>}</div><button className="maker-profile-link" onClick={()=>openPublicProfile(o.owner_id)}>Профиль <ChevronRight size={14}/></button></div>
       <div className="maker-deal-type"><span className={o.side==='sell'?'maker-deal-type-sell':'maker-deal-type-buy'}>{o.side==='sell'?'ПОКУПКА USDT':'ПРОДАЖА USDT'}</span><span>ОБЪЯВЛЕНИЕ P2P</span></div>
       <div className="maker-price-strip"><div><small>КУРС ЗА 1 USDT</small><b>{money(Number(o.price),2)} ₽</b></div><span className="maker-pair-tag">USDT / RUB</span></div>
       <div className="maker-facts-grid"><div className="maker-limit-fact"><small>ЛИМИТЫ СДЕЛКИ</small><b>{money(Number(o.min_amount)*Number(o.price),0)} – {money(Number(o.max_amount)*Number(o.price),0)} ₽</b><span>≈ {money(Number(o.min_amount),2)} – {money(Number(o.max_amount),2)} USDT</span></div><div><small>ДОСТУПНО СЕЙЧАС</small><b>{money(Number(o.available_amount),4)} USDT</b></div></div>
       {o.terms&&<div className="maker-terms-panel"><small>УСЛОВИЯ ПРОДАВЦА</small><p>{o.terms}</p></div>}
       <div className="maker-card-footer"><span><ShieldCheck size={15}/> Сделка через ордер ZENVEX</span><button className={o.side==='sell'?'buy-ad':'sell-ad'} onClick={()=>createServerOrder(o)}>{o.side==='sell'?'Купить USDT':'Продать USDT'} <ArrowRight size={16}/></button></div>
     </article>)}</div>}
     <div className="home-info-note"><ShieldCheck size={17}/><span>Проверяй ник контрагента и условия до создания ордера. Платформа не принимает банковские платежи и не выполняет автоматический перевод USDT.</span></div>
    </>}
    {offerManagerTab!=='market'&&<section className="order-ads-management market-own-ads">
      <div className="list-heading offer-management-heading"><b>Мои объявления</b><div><span>{myOffers.length}</span><button className="offer-create-button" onClick={openNewOffer} aria-label="Создать объявление"><Plus size={18}/></button></div></div>
      <div className="offer-management-list">{myOffers.map(o=><article className="offer-management-card offer-detail-card" key={o.id}>
        <div className="offer-detail-head"><b className={o.side==='buy'?'order-buy-label':'order-sell-label'}>{o.side==='buy'?'Покупка':'Продажа'} USDT</b><span className={'order-state '+(o.status==='active'?'state-active':o.status==='paused'?'state-cancelled':'state-completed')}>{o.status==='active'?'Активно':o.status==='paused'?'Пауза':'Закрыто'}</span></div>
        <div className="offer-detail-date">{o.created_at?dateTime(new Date(o.created_at).getTime()):'Объявление ZENVEX'}</div>
        <div className="offer-detail-rows">
          <div><span>Цена</span><b>{money(Number(o.price),2)} RUB/USDT</b></div>
          <div><span>Общее количество</span><b>{money(Number(o.max_amount),4)} USDT</b></div>
          <div><span>Доступно сейчас</span><b>{money(Number(o.available_amount),4)} USDT</b></div>
          <div><span>Лимиты</span><b>{money(Number(o.min_amount)*Number(o.price),0)} – {money(Number(o.max_amount)*Number(o.price),0)} RUB</b></div>
          <div className="offer-detail-id"><span>ID объявления</span><b>{o.id}</b><button type="button" onClick={()=>{void navigator.clipboard?.writeText(String(o.id));showNotice('ID объявления скопирован')}} aria-label="Скопировать ID"><Copy size={16}/></button></div>
        </div>
        <div className="offer-detail-payments"><span>Способ оплаты</span><b>{(o.payment_methods||[]).length?(o.payment_methods||[]).join(' · '):'По договорённости'}</b></div>
        {o.terms&&<div className="offer-terms-visible"><small>УСЛОВИЯ ОБЪЯВЛЕНИЯ</small><p>{o.terms}</p></div>}
        <div className="offer-management-actions"><button className="secondary-button" disabled={o.status==="closed"} onClick={()=>editOffer(o)}>Редактировать</button><select aria-label="Статус объявления" value={o.status||'active'} onChange={e=>apiRequest('/api/offers/'+o.id+'/status','POST',{status:e.target.value}).then(async()=>{const [m,f]=await Promise.all([apiRequest('/api/offers?mine=1'),apiRequest('/api/offers')]);setMyOffers(m.offers||[]);setOffers(f.offers||[]);showNotice('Статус объявления обновлён')}).catch(err=>showNotice('Не удалось изменить объявление: '+err.message))}><option value="active">Активно</option><option value="paused">Пауза</option><option value="closed">Закрыть</option></select><button className="delete-offer-button" onClick={()=>deleteOffer(o)}><LogOut size={14}/> Удалить</button></div>
      </article>)}</div>
    </section>}
    {offerComposerOpen&&createPortal(<div className="zenvex-modal-backdrop offer-composer-backdrop" onClick={()=>setOfferComposerOpen(false)}><section className="zenvex-order-detail offer-composer-modal" onClick={e=>e.stopPropagation()}>
      <div className="order-detail-header"><div><span className="section-kicker">ZENVEX · P2P AD</span><h2>{editingOfferId?'Редактировать объявление':'Новое объявление'}</h2><small>Заполни параметры и опубликуй предложение</small></div><button className="zenvex-modal-close" onClick={()=>setOfferComposerOpen(false)} aria-label="Закрыть"><X size={18}/></button></div>
      <div className="p2p-create-panel">
        <div className="p2p-side-switch"><button className={offerSide==='buy'?'active':''} onClick={()=>setOfferSide('buy')}>Покупаю USDT</button><button className={offerSide==='sell'?'active':''} onClick={()=>setOfferSide('sell')}>Продаю USDT</button></div>
        <label>Цена за 1 USDT · RUB</label><input className="market-input" value={offerPrice} onChange={e=>setOfferPrice(e.target.value)} inputMode="decimal" placeholder="Укажи свой курс"/>
        <div className="offer-form-grid"><div><label>Мин. сумма · RUB</label><input className="market-input" value={offerMin} onChange={e=>setOfferMin(e.target.value)} inputMode="decimal" placeholder="Минимум ₽"/><small className="amount-convert-hint">≈ {Number(offerPrice)>0&&Number(offerMin)>0?money(Number(offerMin.replace(',','.'))/Number(offerPrice))+' USDT':'— USDT'}</small></div><div><label>Макс. сумма · RUB</label><input className="market-input" value={offerMax} onChange={e=>setOfferMax(e.target.value)} inputMode="decimal" placeholder="Максимум ₽"/><small className="amount-convert-hint">≈ {Number(offerPrice)>0&&Number(offerMax)>0?money(Number(offerMax.replace(',','.'))/Number(offerPrice))+' USDT':'— USDT'}</small></div></div>
        <label>Объём объявления · RUB</label><input className="market-input" value={offerAvailable} onChange={e=>setOfferAvailable(e.target.value)} inputMode="decimal" placeholder="Сколько рублей доступно"/><small className="amount-convert-hint">Объём в USDT: {Number(offerPrice)>0&&Number(offerAvailable)>0?money(Number(offerAvailable.replace(',','.'))/Number(offerPrice))+' USDT':'—'}</small>
        <label>Условия сделки</label><textarea className="market-input" rows={3} value={offerTerms} onChange={e=>setOfferTerms(e.target.value)} placeholder="Опиши условия обмена и важные детали"/>
        <div className="offer-form-actions"><button className="primary-button" onClick={publishOffer}>{editingOfferId?'Сохранить изменения':'Опубликовать объявление'} <ArrowRight size={16}/></button>{editingOfferId&&<button className="secondary-button" onClick={cancelOfferEdit}>Отмена</button>}</div>
      </div>
    </section></div>,document.body)}
  
  </section>

  const renderReferrals = () => <section className="page-section referrals-page">
    <div className="page-heading"><span className="section-kicker">ZENVEX PARTNER PROGRAM</span><h1>Твоя сеть.<br/><span>Твой статус.</span></h1><p>Приглашай активных участников в P2P-маркет ZENVEX и отслеживай их прогресс.</p></div>
    <div className="referral-link-card"><span className="section-kicker">ТВОЯ ПЕРСОНАЛЬНАЯ ССЫЛКА</span><b>{referralCode}</b><p>Каждый участник, который зарегистрируется по твоей ссылке, появится в списке приглашений.</p><button className="primary-button" onClick={()=>copy('https://t.me/ZENVEXagent?start='+referralCode,'Реферальная ссылка')}><Copy size={15}/> Скопировать приглашение</button></div>
    <div className="referral-metrics"><div><small>ПРИГЛАШЕНО</small><b>{referralCount}</b><span>всего регистраций</span></div><div><small>АКТИВНЫЕ</small><b>{referralStats.active}<i> / 25</i></b><span>выполнили условия</span></div><div><small>ОБОРОТ СЕТИ</small><b>{money(Number(referralStats.referred_turnover_rub/90))} USDT</b><span>по завершённым сделкам</span></div></div>
    <div className="referral-progress-card"><div className="referral-progress-top"><div><span className="section-kicker">VERIFIED MAKER</span><h2>{referralStats.verified_maker?'Статус получен':'Путь к галочке'}</h2></div><span className="referral-progress-count">{referralStats.active}/25</span></div><p>{referralStats.verified_maker?'Ты выполнил условия программы. Отметка проверенного мейкера доступна в твоих объявлениях.':`Осталось активных партнёров: ${Math.max(0,25-referralStats.active)}. Одного запуска бота недостаточно.`}</p><div className="referral-progress-track"><span style={{width:Math.min(100,referralStats.active/25*100)+'%'}}/></div><small>Учитываются приглашённые участники, которые создали объявление и завершили минимум одну сделку с ненулевым оборотом.</small></div>
    <div className="referral-list-head"><div><span className="section-kicker">YOUR NETWORK</span><h2>Приглашённые участники</h2></div><b>{referralPeople.length}</b></div>
    <div className="referral-people-list">{referralPeople.length===0?<div className="trade-empty"><div className="trade-empty-icon"><Users size={22}/></div><b>Пока нет приглашений</b><p>Скопируй свою ссылку и поделись ей. Новые участники появятся здесь.</p></div>:referralPeople.map((p,i)=><article className="referral-person-card" key={p.username||p.created_at+i}>
      <div className="referral-person-top"><span className="referral-person-avatar">{(p.first_name||'U').slice(0,1).toUpperCase()}</span><div className="referral-person-identity"><b>{p.first_name||'Пользователь Telegram'}</b><span>Участник ZENVEX</span></div><span className={'referral-person-status '+(p.is_active?'is-active':'')}>{p.is_active?'Активен':'Не активен'}</span></div>
      <div className="referral-person-details"><div><small>РЕГИСТРАЦИЯ</small><b>{new Date(p.created_at).toLocaleDateString('ru-RU')}</b></div><div><small>ОБЪЯВЛЕНИЕ</small><b>{p.published_offer?'Создано':'Не создано'}</b></div><div><small>ОБОРОТ</small><b>{money(Number(p.turnover_rub||0)/90)} USDT</b></div></div>
    </article>)}</div>
    <div className="referral-rules-card"><div className="referral-rules-icon"><ShieldCheck size={19}/></div><div><h3>Как получить статус проверенного мейкера?</h3><p>Пригласи 25 участников. Каждый должен создать хотя бы одно объявление и провести минимум одну завершённую сделку с ненулевым оборотом. Одного нажатия /start недостаточно. Оборот учитывается только по ордерам со статусом «Завершён».</p></div></div>
  </section>

  useEffect(()=>{
    if(authStatus!=='verified')return
    let alive=true
    const refreshIdentityAndAdmin=async()=>{
      try{
        const me=await apiRequest('/api/me')
        if(alive&&me.user)setAuthUser(me.user)
      }catch{}
      if(!alive||!['admin','superadmin'].includes(authUser?.role||'')||tab!=='Профиль')return
      try{
        const [users,orders]=await Promise.all([apiRequest('/api/admin/users'),apiRequest('/api/admin/orders')])
        if(alive){setAdminUsers(users.users||[]);setAdminOrders(orders.orders||[])}
      }catch{}
    }
    void refreshIdentityAndAdmin()
    const timer=window.setInterval(refreshIdentityAndAdmin,5000)
    return()=>{alive=false;window.clearInterval(timer)}
  },[authStatus,authUser?.role,tab])

  const renderProfile = () => <section className="page-section clean-profile">
    <div className="profile-hero"><div className="profile-avatar-large">{firstName.slice(0,1).toUpperCase()}</div><div className="profile-identity"><span className="section-kicker">PERSONAL ACCOUNT</span><div className="profile-title-row"><h1>{firstName}</h1><div className="profile-status-badges">{(profileStats.verified_maker||referralStats.verified_maker)&&<button className="verified-maker-icon badge-trigger" title="Проверенный мейкер" aria-label="Проверенный мейкер" onClick={()=>setBadgeInfo('verified')}><VerifiedIcon size={14}/></button>}{authUser?.role==='superadmin'&&<button className="staff-badge staff-admin badge-trigger" onClick={()=>setBadgeInfo('admin')}><AdminIcon/> ADMIN</button>}{['admin','operator'].includes(authUser?.role||'')&&<button className="staff-badge staff-operator badge-trigger" onClick={()=>setBadgeInfo('team')}>◆ TEAM</button>}</div></div><div className="profile-id-row"><p className="profile-user-id">TELEGRAM ID · {userId}</p><button type="button" className="uid-copy-button" onClick={()=>walletUid&&copy(String(walletUid),'UID')} disabled={!walletUid} aria-label="Скопировать UID ZENVEX"><span>UID</span><b>{walletUid??'…'}</b><Copy size={14}/></button></div></div></div>
    <div className="profile-rank-card"><div><span className="section-kicker">ТВОЙ СТАТУС</span><b>{profileStats.level}</b><small>Репутация участника ZENVEX</small></div><div className="rank-symbol">✦</div></div>
    <div className="profile-kpi-grid"><button type="button" className="profile-turnover-kpi" onClick={()=>{setOwnTurnoverOpen(v=>!v);if(!ownTurnoverOpen)void loadOwnTurnover(7)}} aria-expanded={ownTurnoverOpen}><small>ОБОРОТ</small><b>{money(Number(profileStats.turnover_usdt||profileStats.turnover_rub/90))} USDT</b><span>{ownTurnoverOpen?'Скрыть график':'Нажми, чтобы открыть график'}</span></button><div><small>ЗАВЕРШЕНО</small><b>{profileStats.completed_orders}</b><span>Успешные операции</span></div><button type="button" className="profile-rating-kpi" onClick={()=>void openOwnReviews()} aria-label="Открыть отзывы и рейтинг"><small>РЕЙТИНГ</small><b>{profileStats.rating_count?Number(profileStats.rating_average).toFixed(1)+' ★':'—'}</b><span>Посмотреть отзывы <ChevronRight size={13}/></span></button><div><small>ПРИГЛАШЕНО</small><b>{referralCount}</b><span>Регистрации по ссылке</span></div></div>
    {ownTurnoverOpen&&<div className="public-turnover-chart own-turnover-chart"><div className="public-turnover-heading"><div><span className="section-kicker">TRADE ACTIVITY</span><h3>Мой оборот</h3></div><b>{money(ownTurnoverPoints.reduce((sum,p)=>sum+Number(p.turnover_usd||0),0))} $</b></div><div className="public-turnover-periods">{[1,7,14,30].map(days=><button type="button" key={days} className={ownTurnoverPeriod===days?'active':''} onClick={()=>void loadOwnTurnover(days)}>{days===1?'1 день':days+' дней'}</button>)}</div>{ownTurnoverLoading?<div className="public-turnover-empty">Загружаем график…</div>:ownTurnoverPoints.length?<><svg className="public-turnover-svg" viewBox="0 0 320 112" role="img" aria-label="График моего оборота в долларах"><line x1="8" y1="94" x2="312" y2="94"/><line x1="8" y1="54" x2="312" y2="54"/><line x1="8" y1="14" x2="312" y2="14"/><polyline className="public-turnover-area" points={'8,94 '+ownTurnoverPoints.map((p,i)=>{const max=Math.max(1,...ownTurnoverPoints.map(x=>Number(x.turnover_usd||0)));const x=8+(i*Math.max(1,304/(ownTurnoverPoints.length-1||1)));const y=94-(Number(p.turnover_usd||0)/max)*78;return x.toFixed(1)+','+y.toFixed(1)}).join(' ')+' 312,94'}/><polyline className="public-turnover-line" points={ownTurnoverPoints.map((p,i)=>{const max=Math.max(1,...ownTurnoverPoints.map(x=>Number(x.turnover_usd||0)));const x=8+(i*Math.max(1,304/(ownTurnoverPoints.length-1||1)));const y=94-(Number(p.turnover_usd||0)/max)*78;return x.toFixed(1)+','+y.toFixed(1)}).join(' ')}/></svg><div className="public-turnover-labels"><span>{ownTurnoverPoints[0]?.label||''}</span><span>{ownTurnoverPoints[ownTurnoverPoints.length-1]?.label||''}</span></div></>:<div className="public-turnover-empty">За этот период завершённых сделок нет</div>}</div>}
    <div className="clean-section-head"><div><span className="section-kicker">ACCOUNT & SECURITY</span><h2>Аккаунт и помощь</h2></div></div>
    <div className="profile-menu-list">
      <button onClick={()=>{setSupportMessage("");setSupportOpen(true)}}><span className="profile-menu-icon"><Headphones size={19}/></span><span><b>Поддержка ZENVEX</b><small>Связаться с командой</small></span><ChevronRight size={18}/></button>
      <button onClick={()=>setShowFaq(!showFaq)}><span className="profile-menu-icon"><CircleHelp size={19}/></span><span><b>Частые вопросы</b><small>Ответы о P2P-сделках</small></span><ChevronRight size={18}/></button>
      <button onClick={()=>showNotice('Перед сделкой сверяй имя получателя, реквизиты и сумму. Не сообщай коды и seed-фразы.')}><span className="profile-menu-icon"><ShieldCheck size={19}/></span><span><b>Безопасность</b><small>Правила защиты сделки</small></span><ChevronRight size={18}/></button>
      <button onClick={()=>showNotice('Уведомления приходят через Telegram-бота @ZENVEXagent.')}><span className="profile-menu-icon"><Bell size={19}/></span><span><b>Уведомления</b><small>Настройки Telegram</small></span><ChevronRight size={18}/></button>
    </div>
    <div className="official-bot-card"><span className="section-kicker">OFFICIAL TELEGRAM</span><b>@ZENVEXagent</b><p>Официальный бот и точка входа в Mini App.</p><a href="https://t.me/ZENVEXagent" target="_blank" rel="noreferrer">Открыть бота <ArrowRight size={15}/></a></div>
{showFaq&&<div className="inline-panel faq-panel"><b>Часто задаваемые вопросы</b><details className="faq-item"><summary>Как купить или продать USDT?</summary><p>Открой вкладку «Объявления», выбери направление и объявление. Нажми «Купить» или «Продать», укажи количество в пределах лимитов. После этого ордер появится во вкладке «Ордера».</p></details><details className="faq-item"><summary>Как создать своё объявление?</summary><p>Перейди в «Ордера», выбери «Покупаю USDT» или «Продаю USDT», укажи курс, минимальный и максимальный лимит, доступный объём и условия. Затем нажми «Опубликовать объявление».</p></details><details className="faq-item"><summary>Как удалить или приостановить объявление?</summary><p>Во вкладке «Ордера» найди своё объявление. Можно изменить его статус на «Пауза» или «Закрыть», либо удалить. Удалённое объявление исчезает с рынка, история ордеров сохраняется.</p></details><details className="faq-item"><summary>Что делать, если возник спор?</summary><p>Не подтверждай завершение, если расчёт не проверен. Напиши в поддержку через профиль и приложи номер ордера и описание ситуации. Не отправляй данные карты, коды или секретные фразы.</p></details></div>}{['admin','superadmin'].includes(authUser?.role||'')&&<div className="inline-panel admin-panel"><div className="admin-panel-heading"><span className="admin-panel-icon"><ShieldCheck size={20}/></span><div><span className="section-kicker">ZENVEX CONTROL CENTER</span><h2>Панель администратора</h2><p>Пользователи, безопасность, апелляции и поддержка — в одном месте.</p></div></div><div className="admin-toolbar"><button className="secondary-button" onClick={()=>Promise.all([apiRequest('/api/admin/users'),apiRequest('/api/admin/orders')]).then(([u,o])=>{setAdminUsers(u.users||[]);setAdminOrders(o.orders||[])}).catch(e=>showNotice('Админка: '+e.message))}>Загрузить пользователей и ордера</button><button className="secondary-button" onClick={()=>loadSupportInbox('')}>Открыть поддержку</button></div><div className="admin-overview admin-kpi-grid"><b>Пользователи: {adminUsers.length}</b><b>Ордеров: {adminOrders.length}</b><b>Оборот по завершённым: {money(adminUsers.reduce((s,u)=>s+Number(u.turnover_usdt||Number(u.turnover_rub||0)/90),0))} USDT</b></div><div className="admin-section-heading"><div><span className="section-kicker">ESCROW CONTROL</span><h3>Апелляции и споры</h3></div><span className="admin-section-count">{adminOrders.filter(o=>o.status==='disputed').length}</span></div><div className="admin-appeals-manager"><div className="list-heading"><b>Решение по спору</b><span>{adminOrders.filter(o=>o.status==='disputed').length} ОТКРЫТО</span></div><p>Пока спор открыт, зарезервированные USDT заморожены. Выбери сторону, в пользу которой принимается решение.</p>{adminOrders.filter(o=>o.status==='disputed').length?adminOrders.filter(o=>o.status==='disputed').map(o=><article className="admin-review-item admin-appeal-item" key={o.id}><div className="admin-review-item-head"><span><b>Ордер №{o.id}</b><small>Покупатель: {o.buyer_name||o.buyer_id} · Продавец: {o.seller_name||o.seller_id}</small><small>{money(Number(o.amount),4)} USDT · {money(Number(o.amount)*Number(o.price))} RUB</small></span><b className="order-state state-disputed">АПЕЛЛЯЦИЯ</b></div><small>Резерв: {o.escrow_status==='held'?'заморожен':'ошибка: резерв не удерживается'}</small><div className="admin-appeal-actions"><button className="secondary-button" disabled={adminAppealBusy!==null||o.escrow_status!=='held'} onClick={()=>void resolveAdminAppeal(o.id,'buyer')}>{adminAppealBusy===o.id?'Закрываем…':'В пользу покупателя'}</button><button className="secondary-button" disabled={adminAppealBusy!==null||o.escrow_status!=='held'} onClick={()=>void resolveAdminAppeal(o.id,'seller')}>В пользу продавца</button></div></article>):<div className="orders-empty-state">Открытых апелляций нет</div>}</div><div className="admin-section-heading"><div><span className="section-kicker">MEMBERS & PERMISSIONS</span><h3>Пользователи и доступы</h3><p>Роли, UID, статус участника и галочка мейкера.</p></div><span className="admin-section-count">{adminUsers.length}</span></div><div className="admin-users-list">{adminUsers.map(u=><div className="admin-user admin-user-expanded" key={u.telegram_id}><div className="admin-user-main"><b>{u.first_name||u.telegram_id} {u.role==='superadmin'?<button className="staff-badge staff-admin badge-trigger" onClick={()=>setBadgeInfo('admin')}>◆ ADMIN</button>:['admin','operator'].includes(u.role)?<button className="staff-badge staff-operator badge-trigger" onClick={()=>setBadgeInfo('team')}>◆ TEAM</button>:null} {(u.verified_maker_override||u.effective_verified_maker)&&<button className="verified-maker-badge badge-trigger" onClick={()=>setBadgeInfo('verified')}><VerifiedIcon/></button>}</b><span>{u.telegram_id} · UID {u.uid}</span><small>Оборот: {money(Number(u.turnover_usdt||Number(u.turnover_rub)/90))} USDT · Завершено: {u.completed_orders}</small><small>Статус: {u.effective_level||u.level_override||'Новичок'} · {u.level_override?'Назначен вручную':'Автоматически'}</small><small>Рефералы: {u.referrals} · Рейтинг: {Number(u.rating_average||0).toFixed(1)} ({u.rating_count})</small></div><div className="admin-user-controls"><select value={u.role} disabled={authUser?.role!=='superadmin'||u.role==='superadmin'} onChange={e=>apiRequest('/api/admin/users/'+u.telegram_id+'/role','POST',{role:e.target.value}).then(()=>{setAdminUsers(prev=>prev.map(x=>x.telegram_id===u.telegram_id?{...x,role:e.target.value}:x));showNotice('Роль обновлена')}).catch(err=>showNotice('Ошибка: '+err.message))}><option value="user">Пользователь</option><option value="operator">Сотрудник биржи (TEAM)</option><option value="admin">Старший сотрудник (TEAM)</option></select><select value={u.uid>=2&&u.uid<=10?'admin':'normal'} disabled={authUser?.role!=='superadmin'||u.role==='superadmin'} onChange={e=>apiRequest('/api/admin/users/'+u.telegram_id+'/admin-uid','POST',{assigned:e.target.value==='admin'}).then(r=>{setAdminUsers(prev=>prev.map(x=>x.telegram_id===u.telegram_id?{...x,uid:Number(r.uid)}:x));showNotice(e.target.value==='admin'?'Админский UID выдан: '+r.uid:'Админский UID отозван. Новый UID: '+r.uid)}).catch(err=>showNotice('Не удалось изменить UID: '+(err.message==='ADMIN_UID_POOL_FULL'?'Все админские UID 2–10 уже заняты':err.message)))}><option value="normal">Обычный UID</option><option value="admin">Админский UID (2–10)</option></select><select value={u.level_override||'auto'} disabled={authUser?.role!=='superadmin'} onChange={e=>apiRequest('/api/admin/users/'+u.telegram_id+'/level','POST',{level:e.target.value==='auto'?null:e.target.value}).then(()=>{setAdminUsers(prev=>prev.map(x=>x.telegram_id===u.telegram_id?{...x,level_override:e.target.value==='auto'?null:e.target.value}:x));showNotice('Статус обновлён')}).catch(err=>showNotice('Ошибка статуса: '+err.message))}><option value="auto">Автостатус</option><option value="Новичок">Новичок</option><option value="Опытный">Опытный</option><option value="Эксперт">Эксперт</option><option value="VIP">VIP</option></select><select value={u.verified_maker_override?'verified':'standard'} disabled={authUser?.role!=='superadmin'} onChange={e=>apiRequest('/api/admin/users/'+u.telegram_id+'/verified-maker','POST',{verified_maker:e.target.value==='verified'}).then(()=>{setAdminUsers(prev=>prev.map(x=>x.telegram_id===u.telegram_id?{...x,verified_maker_override:e.target.value==='verified'}:x));showNotice('Статус мейкера обновлён')}).catch(err=>showNotice('Ошибка статуса: '+err.message))}><option value="standard">Без галочки</option><option value="verified">✓ Проверенный мейкер</option></select></div></div>)}</div><div className="admin-review-manager">
      <div className="admin-section-heading"><div><span className="section-kicker">REPUTATION</span><h3>Управление отзывами</h3></div><span className="admin-section-count">{adminReviews.length}</span></div><div className="list-heading"><b>Отзывы пользователей</b><span>{adminReviews.length} ОТЗЫВОВ</span></div>
      <p>Выбери пользователя, чтобы посмотреть опубликованные отзывы и удалить конкретный комментарий.</p>
      <select className="market-input" value={adminReviewUserId} onChange={e=>{setAdminReviewUserId(e.target.value);setAdminReviewUser(null);setAdminReviews([])}}><option value="">Выбери пользователя</option>{adminUsers.map(u=><option key={u.telegram_id} value={u.telegram_id}>{u.first_name||'Пользователь'} · {u.telegram_id}</option>)}</select>
      <button className="secondary-button" disabled={!adminReviewUserId||adminReviewsLoading} onClick={()=>void loadAdminReviews()}>{adminReviewsLoading?'Загружаем…':'Показать отзывы'}</button>
      {adminReviewUser&&<div className="admin-review-user"><b>{adminReviewUser.first_name||'Пользователь'}</b><small>Telegram ID: {adminReviewUser.telegram_id}</small></div>}
      {adminReviews.map(review=><article className="admin-review-item" key={review.id}>
        <div className="admin-review-item-head"><span><b>{review.rater_name||'Участник'}</b><small>Ордер №{review.order_id} · {dateTime(new Date(review.created_at).getTime())}</small></span><b className="admin-review-stars">{'★'.repeat(Number(review.score))}</b></div>
        <p>{review.comment||'Без комментария'}</p>
        <button className="admin-review-delete" disabled={adminReviewDeleting!==null} onClick={()=>void deleteAdminReview(review)}>{adminReviewDeleting===review.id?'Удаляем…':'Удалить отзыв'}</button>
      </article>)}
      {adminReviewUser&&!adminReviews.length&&!adminReviewsLoading&&<div className="empty-state">У этого пользователя пока нет опубликованных отзывов.</div>}
    </div><div className="admin-section-heading"><div><span className="section-kicker">CUSTOMER CARE</span><h3>Поддержка · входящие</h3></div><span className="admin-section-count">{supportInbox.length}</span></div><div className="list-heading"><b>Диалоги</b><span>{supportInbox.length} ДИАЛОГОВ</span></div><div className="support-admin-tools"><input className="market-input" value={supportSearch} onChange={e=>setSupportSearch(e.target.value)} onKeyDown={e=>e.key==='Enter'&&loadSupportInbox()} placeholder="Telegram ID или имя"/><button className="secondary-button" onClick={()=>loadSupportInbox()} disabled={supportAdminLoading}>{supportAdminLoading?'Загрузка…':'Найти'}</button><button className="secondary-button" onClick={()=>loadSupportInbox('')}>Все</button></div><div className="support-inbox-list">{supportInbox.map(c=><button className={'support-conversation '+(supportTarget?.telegram_id===c.telegram_id?'selected':'')} key={c.telegram_id} onClick={()=>openSupportThread(c)}><span><b>{c.first_name||'Пользователь'}</b><small>ID: {c.telegram_id} · {c.message_count} сообщ.</small><small>{c.last_direction==='in'?'Входящее: ':'Ответ: '}{c.last_message}</small></span><ChevronRight size={16}/></button>)}{supportInbox.length===0&&<div className="empty-state">Загрузи входящие обращения или найди пользователя по ID или имени.</div>}</div>{supportTarget&&<div className="support-thread"><div className="support-thread-head"><b>Диалог: {supportTarget.first_name}</b><small>ID: {supportTarget.telegram_id}</small></div><div className="support-thread-messages">{supportThread.map(m=><div className={'support-bubble '+(m.direction==='out'?'out':'in')} key={m.id}><small>{m.direction==='out'?'Поддержка':'Пользователь'} · {dateTime(new Date(m.created_at).getTime())}</small><p>{m.message}</p></div>)}</div><textarea className="market-input" rows={3} value={supportReply} onChange={e=>setSupportReply(e.target.value)} placeholder="Напиши ответ пользователю…"/><button className="primary-button" disabled={!supportReply.trim()} onClick={sendSupportReply}>Ответить в Telegram</button><button className="secondary-button" onClick={()=>copy('/reply '+supportTarget.telegram_id+' ','Команду ответа')}>Скопировать команду для бота</button></div>}<div className="admin-section-heading"><div><span className="section-kicker">TRADE MONITOR</span><h3>Последние ордера</h3></div><span className="admin-section-count">{adminOrders.length}</span></div>{adminOrders.map(o=><div className="admin-order-row" key={o.id}><b>#{o.id} · {money(Number(o.amount))} USDT</b><span>{o.buyer_name||o.buyer_id} → {o.seller_name||o.seller_id}</span><small>{money(Number(o.price))} ₽ · {o.status} · {dateTime(new Date(o.created_at).getTime())}</small><select value={o.status} onChange={e=>apiRequest('/api/orders/'+o.id+'/status','POST',{status:e.target.value}).then(()=>apiRequest('/api/admin/orders')).then(r=>{setAdminOrders(r.orders||[]);showNotice('Статус ордера обновлён')}).catch(err=>showNotice('Ошибка ордера: '+err.message))}><option value="created">Создан</option><option value="accepted">В работе</option><option value="completed">Завершён</option><option value="cancelled">Отменён</option><option value="disputed">Спор</option></select></div>)}</div>}<div className="disclaimer-card"><LogOut size={18}/><p>Не вводи seed-фразы, пароли, данные банковских карт или другую платёжную информацию.</p></div></section>

  return <main className={"app-shell"+(walletInputFocused?" wallet-input-active":"")}><header className="topbar"><button className="brand brand-button" onClick={()=>setTab('Обмен')}><BrandMark variant={brandVariant} className="brand-logo-mark" size={44}/><span className="brand-wordmark"><b>ZENVEX</b><small>CRYPTO EXCHANGE</small></span></button><div className="top-actions"><span className="demo-pill"><span/> ONLINE</span><button className="icon-button" aria-label="Уведомления" onClick={()=>showNotice('Новых уведомлений нет')}><Bell size={18}/></button></div></header>
    {tab==='Обмен'&&(walletAction?renderWalletAction():renderExchange())}{tab==='Ордера'&&renderOrders()}{tab==='Объявления'&&renderMarket()}{tab==='Рефералы'&&renderReferrals()}{tab==='Профиль'&&renderProfile()}
    {!walletInputFocused&&<footer className="footer-note">ZENVEX <span>•</span> USDT / RUB</footer>}
    {!walletInputFocused&&<nav className="bottom-nav" aria-label="Основная навигация">{navItems.map(({label,icon:Icon})=><button key={label} className={tab===label?'active':''} aria-current={tab===label?'page':undefined} onClick={()=>{setTab(label);setWalletAction(null);setShowFaq(false)}}><Icon size={19}/><span>{label==='Объявления'?'P2P':label}</span></button>)}</nav>}


    {orderOffer&&createPortal(<div className="zenvex-modal-backdrop order-amount-backdrop" onClick={()=>setOrderOffer(null)}><section className="zenvex-order-amount-modal" onClick={e=>e.stopPropagation()}>
      <button className="zenvex-modal-close" onClick={()=>setOrderOffer(null)} aria-label="Закрыть"><X size={18}/></button>
      <span className="section-kicker">ZENVEX · P2P ORDER</span><h2>{orderOffer.side==='sell'?'Купить USDT':'Продать USDT'}</h2><p className="order-amount-subtitle">Предложение от {orderOffer.owner_name||'Участник ZENVEX'}</p>
      <div className="order-amount-rate"><span>Курс за 1 USDT</span><b>{money(Number(orderOffer.price),2)} RUB</b></div>
      <label className="order-amount-label">Сумма в RUB</label><input className="market-input order-rub-input" value={orderRubAmount} onChange={e=>setOrderRubAmount(e.target.value)} inputMode="decimal" placeholder="Введи сумму в рублях"/>
      <div className="order-amount-conversion"><span>Ты получишь / передашь</span><b>{Number(orderRubAmount.replace(',','.'))>0?money(Number((Number(orderRubAmount.replace(',','.'))/Number(orderOffer.price)).toFixed(6)),4)+' USDT':'— USDT'}</b></div>
      <p className="order-amount-limits">Лимиты: {money(Number(orderOffer.min_amount)*Number(orderOffer.price),0)} – {money(Math.min(Number(orderOffer.max_amount),Number(orderOffer.available_amount))*Number(orderOffer.price),0)} RUB · доступно {money(Number(orderOffer.available_amount),4)} USDT</p>
      <button className="primary-button" disabled={orderSubmitting||!orderRubAmount.trim()} onClick={submitServerOrder}>{orderSubmitting?'Создаём ордер…':'Создать ордер'} <ArrowRight size={16}/></button>
      <p className="order-detail-disclaimer">Создание ордера не означает оплату. Сумма и статус будут видны в карточке сделки.</p>
    </section></div>,document.body)}
    {selectedOrder&&<div className="zenvex-modal-backdrop order-detail-backdrop" onClick={()=>setSelectedOrder(null)}><section className="zenvex-order-detail order-chat-first" onClick={e=>e.stopPropagation()}>
      <div className="order-chat-topbar"><div className="order-chat-order-heading"><small>ZENVEX · P2P ORDER</small><b>Ордер №{selectedOrder.id}</b><em>{selectedOrder.status==='created'?'Ожидает принятия':selectedOrder.status==='accepted'?'Ожидает оплаты':selectedOrder.status==='paid'?(selectedOrder.cancel_requested_at?'Запрос отмены':'Ожидает перевода'):selectedOrder.status==='completed'?'Завершён':selectedOrder.status==='cancelled'?'Отменён':'Апелляция'}</em></div><button className="zenvex-modal-close order-chat-close" onClick={()=>setSelectedOrder(null)} aria-label="Закрыть"><X size={18}/></button></div><div className="order-detail-summary"><div><small>Сумма RUB</small><b>{money(Number(selectedOrder.amount)*Number(selectedOrder.price))} RUB</b></div><div><small>Курс</small><b>{money(Number(selectedOrder.price))} RUB</b></div><div><small>Количество</small><b>{money(Number(selectedOrder.amount),4)} USDT</b></div></div>
      <div className="order-detail-participants"><span>Контрагент</span><b>{selectedOrder.counterparty_name||'Контрагент'}</b></div>
      <div className="order-detail-timeline"><b>Статус сделки</b><p>{selectedOrder.status==='created'?'Ордер создан. Продавец должен принять заявку.':selectedOrder.status==='accepted'?'Ордер принят. Покупатель может отметить отправку оплаты.':selectedOrder.status==='paid'?'Покупатель отметил отправку оплаты. Ожидается перевод RUB и подтверждение получения продавцом. 45-минутный срок оплаты больше не действует.':selectedOrder.status==='completed'?'Сделка отмечена завершённой обеими сторонами.':selectedOrder.status==='cancelled'?'Ордер отменён.':'Открыта апелляция. Дождись ответа команды поддержки.'}</p></div>
      <div className="order-detail-actions">
        {selectedOrder.status==='created'&&selectedOrder.seller_id===authUser?.id&&<button className="order-action-primary" disabled={orderActionBusy} onClick={()=>performOrderAction('accept')}>Принять ордер</button>}
        {selectedOrder.status==='accepted'&&selectedOrder.buyer_id===authUser?.id&&<button className="order-action-primary" disabled={orderActionBusy} onClick={()=>performOrderAction('mark_paid')}>Я отправил оплату</button>}
        {selectedOrder.status==='paid'&&!selectedOrder.cancel_requested_at&&selectedOrder.seller_id===authUser?.id&&<button className="order-action-primary" disabled={orderActionBusy} onClick={()=>performOrderAction('complete')}>Подтвердить получение RUB</button>}
        {selectedOrder.status==='completed'&&!selectedOrder.rated_by_me&&<button className="order-action-primary" onClick={()=>{openRatingModal(selectedOrder)}}>Оставить отзыв о контрагенте ★</button>}{selectedOrder.status==='completed'&&selectedOrder.rated_by_me&&<p className="rating-sent">Ты уже оставил отзыв по этому ордеру ✓</p>}
        {['created','accepted'].includes(selectedOrder.status)&&selectedOrder.buyer_id===authUser?.id&&!selectedOrder.cancel_requested_at&&<button className="order-action-danger" disabled={orderActionBusy} onClick={()=>performOrderAction('cancel')}>Отменить ордер</button>}
        {['accepted','paid'].includes(selectedOrder.status)&&!selectedOrder.cancel_requested_at&&<button className="order-action-danger" disabled={orderActionBusy} onClick={()=>performOrderAction('cancel_request')}>Предложить отмену ордера</button>}
        {['accepted','paid'].includes(selectedOrder.status)&&selectedOrder.cancel_requested_at&&<div className="order-detail-timeline"><b>{selectedOrder.cancel_requested_by===authUser?.id?'Запрос на отмену отправлен':'Контрагент запросил отмену'}</b><p>{selectedOrder.cancel_requested_by===authUser?.id?'Ожидаем ответ второй стороны.':'Подтверди отмену, если согласен, или отклони запрос — тогда сделка продолжится.'}</p><p><strong>Автоотмена через {(()=>{const left=Math.max(0,new Date(selectedOrder.cancel_request_expires_at||'').getTime()-orderClockNow);const h=Math.floor(left/3600000),m=Math.floor((left%3600000)/60000),s=Math.floor((left%60000)/1000);return h+'ч '+m+'м '+s+'с'})()}</strong></p>{selectedOrder.cancel_requested_by!==authUser?.id&&<div className="order-detail-actions"><button className="order-action-primary" disabled={orderActionBusy} onClick={()=>performOrderAction('cancel_approve')}>Принять отмену</button><button className="order-action-quiet" disabled={orderActionBusy} onClick={()=>performOrderAction('cancel_reject')}>Отказаться от отмены</button></div>}</div>}
        {['created','accepted','paid'].includes(selectedOrder.status)&&<button className="order-action-quiet" disabled={orderActionBusy} onClick={()=>performOrderAction('appeal')}>Подать апелляцию</button>}{selectedOrder.status==='disputed'&&selectedOrder.appeal_opened_by===authUser?.id&&<button className="order-action-primary appeal-close-own" disabled={orderActionBusy} onClick={()=>performOrderAction('appeal_close')}>Закрыть мою апелляцию · Продолжить ордер</button>}{selectedOrder.status==='disputed'&&authUser?.role==='superadmin'&&<div className="admin-appeal-actions order-appeal-resolution"><button className="order-action-primary" disabled={orderActionBusy} onClick={()=>void resumeAdminAppeal(selectedOrder.id)}>Вернуть в работу</button><button className="order-action-danger" disabled={adminAppealBusy!==null} onClick={()=>void resolveAdminAppeal(selectedOrder.id,'buyer')}>Решить в пользу покупателя</button><button className="order-action-danger" disabled={adminAppealBusy!==null} onClick={()=>void resolveAdminAppeal(selectedOrder.id,'seller')}>Решить в пользу продавца</button></div>}
      </div>
      <div className="order-detail-chat"><div className="order-chat-heading"><b>Чат сделки</b><span>Только участники ордера</span></div><div className="order-chat-messages">{orderMessages.length===0?<div className="order-chat-empty">Сообщений пока нет. Напиши контрагенту здесь.</div>:orderMessages.map(m=><div className={'order-chat-message '+(m.sender_id===authUser?.id?'mine':'theirs')} key={m.id}><small>{m.sender_id===authUser?.id?'Вы':'Контрагент'} · {dateTime(new Date(m.created_at).getTime())}</small><p>{m.message}</p></div>)}</div><div className="order-chat-compose"><input value={orderMessageDraft} onChange={e=>setOrderMessageDraft(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();void sendOrderMessage()}}} maxLength={2000} placeholder="Сообщение контрагенту…"/><button onClick={()=>void sendOrderMessage()} disabled={orderChatSending||!orderMessageDraft.trim()}><ArrowRight size={18}/></button></div></div>
      <p className="order-detail-disclaimer">Подтверждай получение оплаты только после фактического зачисления средств на свой счёт.</p>
    </section></div>}
    {publicProfile&&createPortal(<div className="zenvex-modal-backdrop public-profile-backdrop" onClick={()=>setPublicProfile(null)}><section className="zenvex-profile-modal public-profile-modal" onClick={e=>e.stopPropagation()}><button className="zenvex-modal-close" onClick={()=>setPublicProfile(null)} aria-label="Закрыть"><X size={18}/></button>{publicProfile.loading||profileLoading?<div className="empty-state">Загружаем профиль…</div>:publicProfile.error?<div className="empty-state">{publicProfile.error}</div>:<><div className="public-profile-head"><div className="profile-avatar-large">{(publicProfile.first_name||'U').slice(0,1).toUpperCase()}</div><div className="public-profile-identity"><span className="section-kicker">ZENVEX MEMBER</span><h2 className="public-profile-name">{publicProfile.first_name||'Участник'}{publicProfile.verified_maker&&<button className="verified-maker-icon badge-trigger" title="Проверенный мейкер" aria-label="Проверенный мейкер" onClick={()=>setBadgeInfo('verified')}><VerifiedIcon size={18}/></button>}{publicProfile.role==='superadmin'&&<button className="staff-badge staff-admin badge-trigger" onClick={()=>setBadgeInfo('admin')}><AdminIcon/> ADMIN</button>}{['admin','operator'].includes(publicProfile.role)&&<button className="staff-badge staff-operator badge-trigger" onClick={()=>setBadgeInfo('team')}>◆ TEAM</button>}</h2><p>Участник ZENVEX</p></div></div><div className="profile-rank-card"><div><span className="section-kicker">СТАТУС УЧАСТНИКА</span><b>{publicProfile.level}</b></div></div><div className="profile-kpi-grid"><button type="button" className="public-turnover-kpi" onClick={()=>{const el=document.getElementById('public-turnover-chart');el?.scrollIntoView({behavior:'smooth',block:'center'})}}><small>ОБОРОТ · USD</small><b>{money(Number(publicProfile.turnover_usdt||0))} $</b><span>Нажми, чтобы открыть график</span></button><div><small>ЗАВЕРШЕНО</small><b>{publicProfile.completed_orders}</b></div><div><small>РЕЙТИНГ</small><b>{publicProfile.rating_count?Number(publicProfile.rating_average).toFixed(1)+' ★':'—'}</b></div><div><small>АКТИВНЫЕ ПАРТНЁРЫ</small><b>{publicProfile.active_referrals}</b></div></div><div className="public-turnover-chart" id="public-turnover-chart"><div className="public-turnover-heading"><div><span className="section-kicker">TRADE ACTIVITY</span><h3>Оборот за период</h3></div><b>{money(publicProfileTurnover.reduce((sum,p)=>sum+Number(p.turnover_usd||0),0))} $</b></div><div className="public-turnover-periods">{[1,7,14,30].map(days=><button type="button" key={days} className={publicProfilePeriod===days?'active':''} onClick={()=>{setPublicProfilePeriod(days);if(publicProfile.telegram_id)void loadPublicProfileTurnover(publicProfile.telegram_id,days)}}>{days===1?'1 день':days+' дней'}</button>)}</div>{publicProfileTurnoverLoading?<div className="public-turnover-empty">Загружаем график…</div>:publicProfileTurnover.length?<><svg className="public-turnover-svg" viewBox="0 0 320 112" role="img" aria-label="График оборота в долларах"><line x1="8" y1="94" x2="312" y2="94"/><line x1="8" y1="54" x2="312" y2="54"/><line x1="8" y1="14" x2="312" y2="14"/><polyline className="public-turnover-area" points={'8,94 '+publicProfileTurnover.map((p,i)=>{const max=Math.max(1,...publicProfileTurnover.map(x=>Number(x.turnover_usd||0)));const x=8+(i*Math.max(1,304/(publicProfileTurnover.length-1||1)));const y=94-(Number(p.turnover_usd||0)/max)*78;return x.toFixed(1)+','+y.toFixed(1)}).join(' ')+' 312,94'}/><polyline className="public-turnover-line" points={publicProfileTurnover.map((p,i)=>{const max=Math.max(1,...publicProfileTurnover.map(x=>Number(x.turnover_usd||0)));const x=8+(i*Math.max(1,304/(publicProfileTurnover.length-1||1)));const y=94-(Number(p.turnover_usd||0)/max)*78;return x.toFixed(1)+','+y.toFixed(1)}).join(' ')}/></svg><div className="public-turnover-labels"><span>{publicProfileTurnover[0]?.label||''}</span><span>{publicProfileTurnover[publicProfileTurnover.length-1]?.label||''}</span></div></>:<div className="public-turnover-empty">За этот период завершённых сделок нет</div>}</div><div className="public-profile-reviews"><h3>Отзывы участников</h3>{(publicProfile.reviews||[]).length?publicProfile.reviews.map((r:any)=><article className="public-review" key={r.order_id+'-'+r.created_at}><div><b>{r.rater_name||'Участник'}</b><span>{'★'.repeat(Number(r.score))}</span></div><small>Ордер №{r.order_id} · {dateTime(new Date(r.created_at).getTime())}</small>{r.comment&&<p>{r.comment}</p>}</article>):<p className="public-reviews-empty">Пока нет отзывов</p>}</div><div className="public-profile-footer">Участник ZENVEX · профиль открыт из P2P-сделки</div></>}</section></div>,document.body)}
    {ownReviewsOpen&&createPortal(<div className="zenvex-modal-backdrop" onClick={()=>setOwnReviewsOpen(false)}><section className="zenvex-profile-modal own-reviews-modal" onClick={e=>e.stopPropagation()}><button className="zenvex-modal-close" onClick={()=>setOwnReviewsOpen(false)} aria-label="Закрыть"><X size={18}/></button><span className="section-kicker">ZENVEX · YOUR REPUTATION</span><h2>Мой рейтинг</h2><div className="own-reviews-summary"><b>{profileStats.rating_count?Number(profileStats.rating_average).toFixed(1)+' ★':'—'}</b><span>{profileStats.rating_count} {profileStats.rating_count===1?'отзыв':profileStats.rating_count>=2&&profileStats.rating_count<=4?'отзыва':'отзывов'}</span></div><div className="public-profile-reviews"><h3>Отзывы участников</h3>{ownReviewsLoading?<div className="empty-state">Загружаем отзывы…</div>:ownReviews.length?ownReviews.map(review=><article className="public-review" key={review.id}><div><b>{review.rater_name||'Участник'}</b><span>{'★'.repeat(Number(review.score))}</span></div><small>Ордер №{review.order_id} · {dateTime(new Date(review.created_at).getTime())}</small>{review.comment&&<p>{review.comment}</p>}</article>):<p className="public-reviews-empty">Пока нет отзывов</p>}</div></section></div>,document.body)}
    {walletContactsOpen&&createPortal(<div className="zenvex-modal-backdrop wallet-contacts-backdrop" onClick={()=>setWalletContactsOpen(false)}><section className="zenvex-profile-modal wallet-contacts-modal" onClick={e=>e.stopPropagation()}><button className="zenvex-modal-close" onClick={()=>setWalletContactsOpen(false)} aria-label="Закрыть"><X size={18}/></button><span className="section-kicker">ZENVEX · ADDRESS BOOK</span><h2>Доверенные UID</h2><p className="order-amount-subtitle">Сохрани UID получателей, которым доверяешь. Выбери запись — UID автоматически подставится в форму перевода.</p>{walletContactsLoading?<div className="empty-state">Загружаем адресную книгу…</div>:walletContacts.length===0?<div className="wallet-contacts-empty"><BookUser size={28}/><b>Адресная книга пока пуста</b><span>Введи UID получателя и нажми «Добавить UID в доверенные».</span></div>:<div className="wallet-contacts-list">{walletContacts.map(contact=><div className="wallet-contact-item" key={contact.uid}><button type="button" className="wallet-contact-select" onClick={()=>{setWalletTransferUid(String(contact.uid));setWalletContactsOpen(false);showNotice('UID '+contact.uid+' выбран')}}><span className="wallet-contact-avatar">{(contact.first_name||'U').slice(0,1).toUpperCase()}</span><span><b>{contact.first_name||'Пользователь ZENVEX'}</b><small>UID {contact.uid} · найден в ZENVEX</small></span><Check size={17}/></button><button type="button" className="wallet-contact-remove" onClick={()=>void removeWalletContact(contact.uid)} aria-label="Удалить UID"><X size={16}/></button></div>)}</div>}<div className="wallet-contacts-foot"><ShieldCheck size={15}/> Адресная книга личная. Всегда проверяй UID и сумму перед отправкой.</div></section></div>,document.body)}
    {ratingOrder&&createPortal(<div className="zenvex-modal-backdrop rating-modal-backdrop" onClick={()=>!ratingBusy&&setRatingOrder(null)}><section className="zenvex-order-amount-modal rating-modal" onClick={e=>e.stopPropagation()}><button className="zenvex-modal-close" onClick={()=>setRatingOrder(null)} aria-label="Закрыть"><X size={18}/></button><span className="section-kicker">ZENVEX · TRADE REVIEW</span><h2>Оценить сделку №{ratingOrder.id}</h2><p className="order-amount-subtitle">Отзыв можно оставить только после успешного завершения сделки. Каждый участник оценивает контрагента отдельно.</p><div className="rating-score-picker">{[1,2,3,4,5].map(n=><button type="button" key={n} className={ratingScore>=n?'active':''} onClick={()=>setRatingScore(n)}>★</button>)}</div><textarea className="market-input" rows={4} maxLength={500} value={ratingComment} onChange={e=>setRatingComment(e.target.value)} placeholder="Расскажи о своём опыте (необязательно)…"/><label className="rating-anonymous-toggle"><span className="rating-anonymous-copy"><b>Оставить анонимно</b><small>В профиле будет показано «Анонимный пользователь»</small></span><input type="checkbox" checked={ratingAnonymous} onChange={e=>setRatingAnonymous(e.target.checked)}/><span className="rating-toggle-track"/></label><button className="primary-button" disabled={ratingBusy} onClick={()=>void submitOrderRating()}>{ratingBusy?'Отправляем…':'Опубликовать отзыв'} <ArrowRight size={16}/></button></section></div>,document.body)}
    {badgeInfo&&createPortal(<div className="zenvex-modal-backdrop badge-modal-backdrop" onClick={()=>setBadgeInfo(null)}><section className="zenvex-badge-modal" onClick={e=>e.stopPropagation()}><button className="zenvex-modal-close" onClick={()=>setBadgeInfo(null)} aria-label="Закрыть"><X size={18}/></button><div className={'badge-modal-icon '+(badgeInfo==='verified'?'verified':'admin')}>{badgeInfo==='verified'?<VerifiedIcon size={34}/>:badgeInfo==='admin'?<AdminIcon size={34}/>:<ShieldCheck size={34}/>}</div><span className="section-kicker">ZENVEX ACCOUNT BADGE</span><h2>{badgeInfo==='verified'?'Проверенный мейкер':badgeInfo==='admin'?'Главный администратор ZENVEX':'Команда ZENVEX'}</h2><p>{badgeInfo==='verified'?'Галочка означает, что участник — проверенный мейкер ZENVEX. Она подтверждает статус участника партнёрской программы и может быть выдана главным администратором вручную либо получена автоматически по условиям программы.':' '}{badgeInfo==='admin'?'Значок ADMIN принадлежит главному администратору биржи — владельцу проекта. Это главный управляющий аккаунт, а не обычная роль сотрудника.':''}{badgeInfo==='team'?'Значок TEAM означает, что пользователь — сотрудник биржи ZENVEX. Это член команды поддержки или операционной команды, а не главный администратор и не проверенный мейкер.':''}</p><button className="secondary-button" onClick={()=>setBadgeInfo(null)}>Понятно</button></section></div>,document.body)}
    {supportOpen&&tab==='Профиль'&&<div className="zenvex-modal-backdrop support-modal-backdrop" onClick={()=>setSupportOpen(false)}><section className="zenvex-order-amount-modal support-modal" onClick={e=>e.stopPropagation()}><button className="zenvex-modal-close" onClick={()=>setSupportOpen(false)} aria-label="Закрыть"><X size={18}/></button><span className="section-kicker">ZENVEX · ONLINE SUPPORT</span><h2>Поддержка онлайн</h2><p className="order-amount-subtitle">Опиши вопрос — обращение попадёт команде поддержки.</p><textarea className="market-input support-message-input" rows={5} autoFocus value={supportMessage} onChange={e=>setSupportMessage(e.target.value)} placeholder="Напиши сообщение..."/><button className="primary-button support-send-button" disabled={supportSending} onClick={sendSupport}>{supportSending?'Отправляем…':'Отправить обращение'} <ArrowRight size={16}/></button></section></div>}
    {notice&&<div className="toast-panel" role="status"><Check size={15}/>{notice}</div>}
  </main>
}
export default App
+walletTotalBalance.toFixed(2)+' USD'}</span></div><div className="home-wallet-token" aria-label="Tether USD"><svg viewBox="0 0 64 64" role="img" aria-hidden="true"><circle cx="32" cy="32" r="27" fill="#26A17B"/><path fill="#fff" d="M14 15h36v7H35.5v13h-7V22H14z"/><path fill="#fff" d="M28.5 36h7v13h-7z"/><ellipse cx="32" cy="35" rx="18" ry="5.2" fill="none" stroke="#fff" strokeWidth="2.8"/></svg></div></div>
        <div className="home-wallet-stats"><div><small>ДОСТУПНО</small><b>{walletBalance.toFixed(2)} USDT</b></div><div><small>В ОРДЕРАХ</small><b>{walletInOrders.toFixed(2)} USDT</b></div></div>
        <div className="home-wallet-actions">
          <button type="button" className="p2p-wallet-button deposit" onClick={()=>{setWalletAmount('');setTronDepositSaved(null);setTronDeposits([]);setWalletAction('deposit');void loadTronDeposit()}}><ArrowDownToLine size={19}/><span><b>Депозит</b><small>Пополнить USDT</small></span><ChevronRight size={17}/></button>
          {!walletLedgerMode&&<button type="button" className="p2p-wallet-button withdraw" onClick={()=>{setWalletAmount('10');setWalletAction('withdraw')}}><ArrowUpFromLine size={19}/><span><b>Вывод</b><small>Вывести USDT</small></span><ChevronRight size={17}/></button>}
          <button type="button" className="p2p-wallet-button transfer" style={{gridColumn:'1 / -1'}} onClick={()=>{setWalletAmount('');setWalletTransferUid('');setWalletAction('transfer')}}><ArrowDownUp size={19}/><span><b>Внутренний перевод</b><small>По уникальному UID</small></span><ChevronRight size={17}/></button>
        </div>
        <div className="home-wallet-foot"><ShieldCheck size={14}/> {walletLedgerMode?'ВНУТРЕННИЙ РЕЕСТР USDT · TRON TRC20':'ТЕСТОВЫЙ РЕЖИМ · БЕЗ РЕАЛЬНЫХ ПЕРЕВОДОВ'}</div>
      </section>
      <div className="p2p-home-hero p2p-home-hero-clean">
        <div className="p2p-clean-kicker"><span className="p2p-live-dot"/> P2P MARKET <span className="p2p-clean-line"/></div>
        <div className="p2p-clean-title">
          <span className="p2p-clean-overline">ОБМЕН КРИПТОВАЛЮТЫ</span>
          <h1>ТВОИ УСЛОВИЯ.<br/><em>ТВОЯ СДЕЛКА.</em></h1>
          <p>Покупай и продавай USDT напрямую — выбирай курс и подходящее объявление.</p>
        </div>
        <div className="p2p-clean-pair">
          <span className="p2p-clean-currency"><b>₽</b><span>RUB</span></span>
          <span className="p2p-clean-swap" aria-label="обмен"><ArrowDownUp size={20}/></span>
          <span className="p2p-clean-currency"><b>₮</b><span>USDT</span></span>
          <span className="p2p-clean-network">TRON NETWORK · TRC20</span>
        </div>
        <div className="p2p-clean-bottom"><span>ПРЯМЫЕ СДЕЛКИ</span><span>ПРОЗРАЧНЫЕ УСЛОВИЯ</span><span>КОНТРОЛЬ ОРДЕРА</span></div>
      </div>
      <section className="p2p-trust-panel p2p-benefits-panel">
        <div className="p2p-trust-heading"><span className="section-kicker">ZENVEX P2P</span><b>Торговля без лишнего шума</b><small>Всё важное для работы с объявлениями и сделками — в одном пространстве.</small></div>
        <div className="p2p-trust-grid">
          <article><span className="p2p-trust-icon"><ArrowDownUp size={19}/></span><b>Прямой обмен</b><small>Общайся и заключай сделки напрямую с другими участниками</small></article>
          <article><span className="p2p-trust-icon"><ShieldCheck size={19}/></span><b>Контроль сделки</b><small>Сам выбирай курс, сумму и условия каждого объявления</small></article>
          <article><span className="p2p-trust-icon"><Headphones size={19}/></span><b>Поддержка</b><small>Поддержка рядом, когда нужна помощь с работой платформы</small></article>
        </div>
        <div className="p2p-trust-note"><ShieldCheck size={13}/> Не передавай коды Telegram и проверяй поступление средств перед подтверждением сделки.</div>
      </section>
      <div className="p2p-home-actions">
        <button className="p2p-home-action p2p-home-buy" onClick={()=>{setMarketSide('sell');setTab('Объявления')}}><span className="p2p-action-index">01 / BUY</span><span className="p2p-action-main"><b>Купить USDT</b><ArrowRight size={20}/></span><small>Выбрать объявление продавца</small></button>
        <button className="p2p-home-action p2p-home-sell" onClick={()=>{setMarketSide('buy');setTab('Объявления')}}><span className="p2p-action-index">02 / SELL</span><span className="p2p-action-main"><b>Продать USDT</b><ArrowRight size={20}/></span><small>Найти покупателя и условия</small></button>
      </div>
      <div className="p2p-home-section-head"><div><span className="section-kicker">ОБМЕН МЕЖДУ УЧАСТНИКАМИ</span><h2>P2P-объявления</h2></div><button className="text-link" onClick={()=>setTab('Объявления')}>Все P2P <ArrowRight size={15}/></button></div>
      <div className="p2p-home-offers">
        {offers.slice(0,4).map((offer,i)=><article className="p2p-home-offer" key={offer.id} style={{animationDelay:(i*80)+'ms'}}>
          <div className="p2p-home-offer-user"><span className="p2p-home-avatar">{(offer.owner_name||'Z').slice(0,1).toUpperCase()}</span><div><button className="profile-name-link" onClick={()=>openPublicProfile(offer.owner_id)}>{offer.owner_name||'Участник ZENVEX'}</button><small>{offer.owner_role==='superadmin'&&<button className="staff-badge staff-admin badge-trigger" onClick={()=>setBadgeInfo('admin')}><AdminIcon/> ADMIN</button>}{(offer.owner_role==='admin'||offer.owner_role==='operator')&&<button className="staff-badge staff-operator badge-trigger" onClick={()=>setBadgeInfo('team')}>◆ TEAM</button>}{offer.verified_maker&&<button className="verified-maker-icon badge-trigger" title="Проверенный мейкер" aria-label="Проверенный мейкер" onClick={()=>setBadgeInfo('verified')}><VerifiedIcon size={18}/></button>}{offer.owner_role==='user'&&!offer.verified_maker?'P2P участник':null}</small></div></div>
          <div className="p2p-home-rate"><b>{money(Number(offer.price))} ₽</b><small>за 1 USDT</small></div>
          <div className="p2p-home-limits"><span>Лимит сделки <b>{money(Number(offer.min_amount)*Number(offer.price),0)}–{money(Number(offer.max_amount)*Number(offer.price),0)} RUB</b></span><span>Доступно <b>{money(Number(offer.available_amount),4)} USDT</b></span></div>
          {offer.terms&&<div className="offer-terms-visible"><small>ОПИСАНИЕ</small><p>{offer.terms}</p></div>}
          <button onClick={()=>createServerOrder(offer)}>{offer.side==='sell'?'Купить USDT':'Продать USDT'} <ArrowRight size={15}/></button>
        </article>)}
      </div>
      <div className="p2p-home-shortcuts"><button onClick={()=>setTab('Ордера')}><ClipboardList size={18}/><span><b>Мои ордера</b><small>{serverOrders.length} сделок и заявок</small></span><ChevronRight size={17}/></button><button onClick={()=>setTab('Рефералы')}><Users size={18}/><span><b>Партнёрская программа</b><small>{referralCount} приглашённых</small></span><ChevronRight size={17}/></button></div>
      <section className="zenvex-home-faq">
        <div className="zenvex-section-label"><span>HELP CENTER / 04</span><i>ANSWERS</i></div>
        <h2>Частые вопросы</h2>
        <p className="zenvex-faq-intro">Коротко о том, как устроена торговля на ZENVEX.</p>
        <details className="zenvex-faq-item"><summary>Как начать торговать?</summary><p>Открой «Объявления», выбери покупку или продажу USDT, сравни курс и лимиты. Выбери подходящее предложение и создай ордер.</p></details>
        <details className="zenvex-faq-item"><summary>Как разместить своё объявление?</summary><p>Перейди в раздел «Ордера» и открой создание объявления. Укажи направление, курс, лимиты, доступный объём и условия для контрагента.</p></details>
        <details className="zenvex-faq-item"><summary>Как проходит сделка?</summary><p>После создания ордера следуй его статусам, общайся с контрагентом во встроенном чате и подтверждай действия только после самостоятельной проверки оплаты.</p></details>
        <details className="zenvex-faq-item"><summary>Платформа хранит мои деньги?</summary><p>Да. Средства по сделке хранятся в ордере на бирже до её завершения. После выполнения условий сделки средства переводятся получателю.</p></details>
        <details className="zenvex-faq-item"><summary>Что делать, если возник спор?</summary><p>Открой нужный ордер и используй доступное действие апелляции. Сохрани подтверждения и переписку по сделке.</p></details>
        <div className="zenvex-faq-support"><span><Headphones size={18}/></span><div><b>Нужна помощь?</b><small>Онлайн-поддержка прямо на сайте</small></div><button type="button" onClick={()=>{setTab("Профиль");setSupportMessage("");setSupportOpen(true)}}>Написать <ArrowRight size={15}/></button></div>
      </section>
    </section>
  }
  const resumeAdminAppeal=async(orderId:number)=>{
    if(orderActionBusy)return
    if(!window.confirm('Вернуть ордер №'+orderId+' в работу? Резерв останется замороженным до завершения сделки.'))return
    setOrderActionBusy(true)
    try{
      const result=await apiRequest('/api/admin/orders/'+orderId+'/resume','POST',{})
      const [orders,users,myOrders]=await Promise.all([apiRequest('/api/admin/orders'),apiRequest('/api/admin/users'),apiRequest('/api/orders')])
      setAdminOrders(orders.orders||[]);setAdminUsers(users.users||[]);setServerOrders(myOrders.orders||[])
      setSelectedOrder((myOrders.orders||[]).find((o:ServerOrder)=>o.id===orderId)||result.order)
      setOrderDetailsExpanded(false)
      showNotice('Ордер №'+orderId+' возвращён в работу. Резерв сохранён.')
    }catch(error:any){showNotice('Не удалось вернуть ордер: '+(error?.message||'ошибка'))}
    finally{setOrderActionBusy(false)}
  }
  const resolveAdminAppeal=async(orderId:number,winner:'buyer'|'seller')=>{
    if(adminAppealBusy!==null)return
    const side=winner==='buyer'?'покупателя':'продавца'
    if(!window.confirm('Закрыть апелляцию по ордеру №'+orderId+' в пользу '+side+'? Средства будут перечислены согласно решению.'))return
    setAdminAppealBusy(orderId)
    try{
      await apiRequest('/api/admin/orders/'+orderId+'/resolve','POST',{winner})
      const [orders,users,myOrders]=await Promise.all([apiRequest('/api/admin/orders'),apiRequest('/api/admin/users'),apiRequest('/api/orders')])
      setAdminOrders(orders.orders||[])
      setAdminUsers(users.users||[])
      setServerOrders(myOrders.orders||[])
      if(selectedOrder?.id===orderId)setSelectedOrder(null)
      showNotice('Апелляция №'+orderId+' закрыта в пользу '+side)
    }catch(error:any){showNotice('Не удалось закрыть апелляцию: '+(error?.message||'ошибка'))}
    finally{setAdminAppealBusy(null)}
  }
  const renderOrders = () => <section className="page-section orders-page bybit-page">
    <div className="page-heading"><span className="section-kicker">ZENVEX · P2P DESK</span><h1>Ордера<span>.</span></h1><p>Все твои сделки, сообщения и статусы в одном месте.</p></div>


    <div className="orders-tabs bybit-status-tabs"><button className={orderFilter==='open'?'active':''} onClick={()=>setOrderFilter('open')}>Открытые <i>{serverOrders.filter(o=>['created','accepted','paid'].includes(o.status)).length}</i></button><button className={orderFilter==='completed'?'active':''} onClick={()=>setOrderFilter('completed')}>Завершённые <i>{serverOrders.filter(o=>['completed','cancelled'].includes(o.status)).length}</i></button><button className={orderFilter==='appeals'?'active':''} onClick={()=>setOrderFilter('appeals')}>На апелляции <i>{serverOrders.filter(o=>o.status==='disputed').length}</i></button></div>
    {visibleOrders.length>0?<div className="order-list bybit-order-list">{visibleOrders.map(o=>{
      const isBuyer=o.buyer_id===authUser?.id
      const nick=o.counterparty_name||'Контрагент'
      const statusText=o.status==='created'?'Ожидает принятия':o.status==='accepted'?'Ожидает оплаты':o.status==='paid'?'Ожидает перевода':o.status==='completed'?'Завершён':o.status==='cancelled'?'Отменён':'На апелляции'
      return <article className="bybit-order bybit-order-row" key={o.id} onClick={()=>openOrder(o)}>
        <div className="bybit-order-title"><b className={isBuyer?'order-buy-label':'order-sell-label'}>{isBuyer?'Покупка':'Продажа'} USDT</b><span className={'order-state state-'+o.status}>{statusText}</span></div>
        <div className="bybit-order-values"><div><small>Сумма RUB</small><b>{money(Number(o.amount)*Number(o.price))} RUB</b></div><div><small>Цена</small><b>{money(Number(o.price))} RUB</b></div><div><small>Количество USDT</small><b>{money(Number(o.amount),4)} USDT</b></div></div>
        <div className="bybit-order-meta"><span>Ордер №{o.id}</span><span className="order-counterparty">{nick}</span><time>{dateTime(new Date(o.created_at).getTime())}</time></div>
        <div className="order-card-actions"><button className="order-card-profile" onClick={e=>{e.stopPropagation();void openPublicProfile(o.counterparty_id)}}>Профиль</button>{o.status==='completed'&&!o.rated_by_me&&<button className="order-card-review" onClick={e=>{e.stopPropagation();openRatingModal(o)}} onPointerUp={e=>{e.stopPropagation();openRatingModal(o)}}>Оставить отзыв ★</button>}{o.status==='completed'&&o.rated_by_me&&<button type="button" className="order-card-review order-card-review-done" disabled>Отзыв оставлен ✓</button>}<button className="order-open-button" onClick={e=>{e.stopPropagation();void openOrder(o)}}>Открыть ордер <ChevronRight size={14}/></button></div>
      </article>
    })}</div>:<div className="orders-empty-state">{orderFilter==='open'?'Пока нет открытых ордеров':orderFilter==='completed'?'Завершённых и отменённых ордеров пока нет':'Апелляций пока нет'}</div>}
    <div className="home-info-note"><ShieldCheck size={17}/><span>Чат доступен только участникам сделки. Не переходи в сторонние мессенджеры и не сообщай коды Telegram.</span></div>
    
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
    <div className="orders-tabs bybit-status-tabs market-workspace-tabs"><button className={offerManagerTab==='market'?'active':''} onClick={()=>setOfferManagerTab('market')}>P2P-рынок</button><button className={offerManagerTab==='open'?'active':''} onClick={()=>setOfferManagerTab('open')}>Объявления</button></div>
    {offerManagerTab==='market'&&<>

    <input className="market-search-input" value={marketSearch} onChange={e=>setMarketSearch(e.target.value)} placeholder="Поиск по имени, условиям объявления…"/>
    <div className="p2p-market-tabs"><button className={marketSide==='sell'?'active':''} onClick={()=>setMarketSide('sell')}>Покупка</button><button className={marketSide==='buy'?'active':''} onClick={()=>setMarketSide('buy')}>Продажа</button></div>
    <div className="bybit-market-filters"><label>Сумма RUB<input className="market-input" inputMode="decimal" value={marketAmountFilter} onChange={e=>setMarketAmountFilter(e.target.value)} placeholder="Любая сумма"/></label><label>Сортировка<select className="market-input" value={marketSort} onChange={e=>setMarketSort(e.target.value as 'price'|'orders')}><option value="price">По цене</option><option value="orders">По числу сделок</option></select></label></div>
    <div className="market-list-heading"><b>{marketSide==='sell'?'Купить USDT':marketSide==='buy'?'Продать USDT':'Все предложения'}</b><span>{visibleOffers.length} объявлений</span></div>
    {marketLoading?<div className="empty-state">Загружаем P2P-объявления…</div>:<div className="bybit-market-list">{visibleOffers.map(o=><article className="bybit-maker-card zenvex-maker-card" key={o.id}>
       <div className="maker-card-head"><div className="bybit-maker-identity"><span className="bybit-maker-avatar">{(o.owner_name||'U').slice(0,1).toUpperCase()}</span><div className="maker-identity-copy"><b>{o.owner_name||'Участник ZENVEX'}</b><small>{o.owner_total_orders||0} сделок <i>·</i> {o.owner_completion_rate||0}% завершено <i>·</i> ★ {Number(o.owner_rating||0)>0?Number(o.owner_rating).toFixed(1):'—'}</small></div>{o.verified_maker&&<button className="verified-maker-icon badge-trigger" onClick={()=>setBadgeInfo('verified')} title="Проверенный мейкер"><VerifiedIcon size={16}/></button>}{o.owner_role==='superadmin'&&<button className="staff-badge staff-admin badge-trigger" onClick={()=>setBadgeInfo('admin')}><AdminIcon/> ADMIN</button>}{['admin','operator'].includes(o.owner_role||'')&&<button className="staff-badge staff-operator badge-trigger" onClick={()=>setBadgeInfo('team')}>◆ TEAM</button>}</div><button className="maker-profile-link" onClick={()=>openPublicProfile(o.owner_id)}>Профиль <ChevronRight size={14}/></button></div>
       <div className="maker-deal-type"><span className={o.side==='sell'?'maker-deal-type-sell':'maker-deal-type-buy'}>{o.side==='sell'?'ПОКУПКА USDT':'ПРОДАЖА USDT'}</span><span>ОБЪЯВЛЕНИЕ P2P</span></div>
       <div className="maker-price-strip"><div><small>КУРС ЗА 1 USDT</small><b>{money(Number(o.price),2)} ₽</b></div><span className="maker-pair-tag">USDT / RUB</span></div>
       <div className="maker-facts-grid"><div className="maker-limit-fact"><small>ЛИМИТЫ СДЕЛКИ</small><b>{money(Number(o.min_amount)*Number(o.price),0)} – {money(Number(o.max_amount)*Number(o.price),0)} ₽</b><span>≈ {money(Number(o.min_amount),2)} – {money(Number(o.max_amount),2)} USDT</span></div><div><small>ДОСТУПНО СЕЙЧАС</small><b>{money(Number(o.available_amount),4)} USDT</b></div></div>
       {o.terms&&<div className="maker-terms-panel"><small>УСЛОВИЯ ПРОДАВЦА</small><p>{o.terms}</p></div>}
       <div className="maker-card-footer"><span><ShieldCheck size={15}/> Сделка через ордер ZENVEX</span><button className={o.side==='sell'?'buy-ad':'sell-ad'} onClick={()=>createServerOrder(o)}>{o.side==='sell'?'Купить USDT':'Продать USDT'} <ArrowRight size={16}/></button></div>
     </article>)}</div>}
     <div className="home-info-note"><ShieldCheck size={17}/><span>Проверяй ник контрагента и условия до создания ордера. Платформа не принимает банковские платежи и не выполняет автоматический перевод USDT.</span></div>
    </>}
    {offerManagerTab!=='market'&&<section className="order-ads-management market-own-ads">
      <div className="list-heading offer-management-heading"><b>Мои объявления</b><div><span>{myOffers.length}</span><button className="offer-create-button" onClick={openNewOffer} aria-label="Создать объявление"><Plus size={18}/></button></div></div>
      <div className="offer-management-list">{myOffers.map(o=><article className="offer-management-card offer-detail-card" key={o.id}>
        <div className="offer-detail-head"><b className={o.side==='buy'?'order-buy-label':'order-sell-label'}>{o.side==='buy'?'Покупка':'Продажа'} USDT</b><span className={'order-state '+(o.status==='active'?'state-active':o.status==='paused'?'state-cancelled':'state-completed')}>{o.status==='active'?'Активно':o.status==='paused'?'Пауза':'Закрыто'}</span></div>
        <div className="offer-detail-date">{o.created_at?dateTime(new Date(o.created_at).getTime()):'Объявление ZENVEX'}</div>
        <div className="offer-detail-rows">
          <div><span>Цена</span><b>{money(Number(o.price),2)} RUB/USDT</b></div>
          <div><span>Общее количество</span><b>{money(Number(o.max_amount),4)} USDT</b></div>
          <div><span>Доступно сейчас</span><b>{money(Number(o.available_amount),4)} USDT</b></div>
          <div><span>Лимиты</span><b>{money(Number(o.min_amount)*Number(o.price),0)} – {money(Number(o.max_amount)*Number(o.price),0)} RUB</b></div>
          <div className="offer-detail-id"><span>ID объявления</span><b>{o.id}</b><button type="button" onClick={()=>{void navigator.clipboard?.writeText(String(o.id));showNotice('ID объявления скопирован')}} aria-label="Скопировать ID"><Copy size={16}/></button></div>
        </div>
        <div className="offer-detail-payments"><span>Способ оплаты</span><b>{(o.payment_methods||[]).length?(o.payment_methods||[]).join(' · '):'По договорённости'}</b></div>
        {o.terms&&<div className="offer-terms-visible"><small>УСЛОВИЯ ОБЪЯВЛЕНИЯ</small><p>{o.terms}</p></div>}
        <div className="offer-management-actions"><button className="secondary-button" disabled={o.status==="closed"} onClick={()=>editOffer(o)}>Редактировать</button><select aria-label="Статус объявления" value={o.status||'active'} onChange={e=>apiRequest('/api/offers/'+o.id+'/status','POST',{status:e.target.value}).then(async()=>{const [m,f]=await Promise.all([apiRequest('/api/offers?mine=1'),apiRequest('/api/offers')]);setMyOffers(m.offers||[]);setOffers(f.offers||[]);showNotice('Статус объявления обновлён')}).catch(err=>showNotice('Не удалось изменить объявление: '+err.message))}><option value="active">Активно</option><option value="paused">Пауза</option><option value="closed">Закрыть</option></select><button className="delete-offer-button" onClick={()=>deleteOffer(o)}><LogOut size={14}/> Удалить</button></div>
      </article>)}</div>
    </section>}
    {offerComposerOpen&&createPortal(<div className="zenvex-modal-backdrop offer-composer-backdrop" onClick={()=>setOfferComposerOpen(false)}><section className="zenvex-order-detail offer-composer-modal" onClick={e=>e.stopPropagation()}>
      <div className="order-detail-header"><div><span className="section-kicker">ZENVEX · P2P AD</span><h2>{editingOfferId?'Редактировать объявление':'Новое объявление'}</h2><small>Заполни параметры и опубликуй предложение</small></div><button className="zenvex-modal-close" onClick={()=>setOfferComposerOpen(false)} aria-label="Закрыть"><X size={18}/></button></div>
      <div className="p2p-create-panel">
        <div className="p2p-side-switch"><button className={offerSide==='buy'?'active':''} onClick={()=>setOfferSide('buy')}>Покупаю USDT</button><button className={offerSide==='sell'?'active':''} onClick={()=>setOfferSide('sell')}>Продаю USDT</button></div>
        <label>Цена за 1 USDT · RUB</label><input className="market-input" value={offerPrice} onChange={e=>setOfferPrice(e.target.value)} inputMode="decimal" placeholder="Укажи свой курс"/>
        <div className="offer-form-grid"><div><label>Мин. сумма · RUB</label><input className="market-input" value={offerMin} onChange={e=>setOfferMin(e.target.value)} inputMode="decimal" placeholder="Минимум ₽"/><small className="amount-convert-hint">≈ {Number(offerPrice)>0&&Number(offerMin)>0?money(Number(offerMin.replace(',','.'))/Number(offerPrice))+' USDT':'— USDT'}</small></div><div><label>Макс. сумма · RUB</label><input className="market-input" value={offerMax} onChange={e=>setOfferMax(e.target.value)} inputMode="decimal" placeholder="Максимум ₽"/><small className="amount-convert-hint">≈ {Number(offerPrice)>0&&Number(offerMax)>0?money(Number(offerMax.replace(',','.'))/Number(offerPrice))+' USDT':'— USDT'}</small></div></div>
        <label>Объём объявления · RUB</label><input className="market-input" value={offerAvailable} onChange={e=>setOfferAvailable(e.target.value)} inputMode="decimal" placeholder="Сколько рублей доступно"/><small className="amount-convert-hint">Объём в USDT: {Number(offerPrice)>0&&Number(offerAvailable)>0?money(Number(offerAvailable.replace(',','.'))/Number(offerPrice))+' USDT':'—'}</small>
        <label>Условия сделки</label><textarea className="market-input" rows={3} value={offerTerms} onChange={e=>setOfferTerms(e.target.value)} placeholder="Опиши условия обмена и важные детали"/>
        <div className="offer-form-actions"><button className="primary-button" onClick={publishOffer}>{editingOfferId?'Сохранить изменения':'Опубликовать объявление'} <ArrowRight size={16}/></button>{editingOfferId&&<button className="secondary-button" onClick={cancelOfferEdit}>Отмена</button>}</div>
      </div>
    </section></div>,document.body)}
  
  </section>

  const renderReferrals = () => <section className="page-section referrals-page">
    <div className="page-heading"><span className="section-kicker">ZENVEX PARTNER PROGRAM</span><h1>Твоя сеть.<br/><span>Твой статус.</span></h1><p>Приглашай активных участников в P2P-маркет ZENVEX и отслеживай их прогресс.</p></div>
    <div className="referral-link-card"><span className="section-kicker">ТВОЯ ПЕРСОНАЛЬНАЯ ССЫЛКА</span><b>{referralCode}</b><p>Каждый участник, который зарегистрируется по твоей ссылке, появится в списке приглашений.</p><button className="primary-button" onClick={()=>copy('https://t.me/ZENVEXagent?start='+referralCode,'Реферальная ссылка')}><Copy size={15}/> Скопировать приглашение</button></div>
    <div className="referral-metrics"><div><small>ПРИГЛАШЕНО</small><b>{referralCount}</b><span>всего регистраций</span></div><div><small>АКТИВНЫЕ</small><b>{referralStats.active}<i> / 25</i></b><span>выполнили условия</span></div><div><small>ОБОРОТ СЕТИ</small><b>{money(Number(referralStats.referred_turnover_rub/90))} USDT</b><span>по завершённым сделкам</span></div></div>
    <div className="referral-progress-card"><div className="referral-progress-top"><div><span className="section-kicker">VERIFIED MAKER</span><h2>{referralStats.verified_maker?'Статус получен':'Путь к галочке'}</h2></div><span className="referral-progress-count">{referralStats.active}/25</span></div><p>{referralStats.verified_maker?'Ты выполнил условия программы. Отметка проверенного мейкера доступна в твоих объявлениях.':`Осталось активных партнёров: ${Math.max(0,25-referralStats.active)}. Одного запуска бота недостаточно.`}</p><div className="referral-progress-track"><span style={{width:Math.min(100,referralStats.active/25*100)+'%'}}/></div><small>Учитываются приглашённые участники, которые создали объявление и завершили минимум одну сделку с ненулевым оборотом.</small></div>
    <div className="referral-list-head"><div><span className="section-kicker">YOUR NETWORK</span><h2>Приглашённые участники</h2></div><b>{referralPeople.length}</b></div>
    <div className="referral-people-list">{referralPeople.length===0?<div className="trade-empty"><div className="trade-empty-icon"><Users size={22}/></div><b>Пока нет приглашений</b><p>Скопируй свою ссылку и поделись ей. Новые участники появятся здесь.</p></div>:referralPeople.map((p,i)=><article className="referral-person-card" key={p.username||p.created_at+i}>
      <div className="referral-person-top"><span className="referral-person-avatar">{(p.first_name||'U').slice(0,1).toUpperCase()}</span><div className="referral-person-identity"><b>{p.first_name||'Пользователь Telegram'}</b><span>Участник ZENVEX</span></div><span className={'referral-person-status '+(p.is_active?'is-active':'')}>{p.is_active?'Активен':'Не активен'}</span></div>
      <div className="referral-person-details"><div><small>РЕГИСТРАЦИЯ</small><b>{new Date(p.created_at).toLocaleDateString('ru-RU')}</b></div><div><small>ОБЪЯВЛЕНИЕ</small><b>{p.published_offer?'Создано':'Не создано'}</b></div><div><small>ОБОРОТ</small><b>{money(Number(p.turnover_rub||0)/90)} USDT</b></div></div>
    </article>)}</div>
    <div className="referral-rules-card"><div className="referral-rules-icon"><ShieldCheck size={19}/></div><div><h3>Как получить статус проверенного мейкера?</h3><p>Пригласи 25 участников. Каждый должен создать хотя бы одно объявление и провести минимум одну завершённую сделку с ненулевым оборотом. Одного нажатия /start недостаточно. Оборот учитывается только по ордерам со статусом «Завершён».</p></div></div>
  </section>

  useEffect(()=>{
    if(authStatus!=='verified')return
    let alive=true
    const refreshIdentityAndAdmin=async()=>{
      try{
        const me=await apiRequest('/api/me')
        if(alive&&me.user)setAuthUser(me.user)
      }catch{}
      if(!alive||!['admin','superadmin'].includes(authUser?.role||'')||tab!=='Профиль')return
      try{
        const [users,orders]=await Promise.all([apiRequest('/api/admin/users'),apiRequest('/api/admin/orders')])
        if(alive){setAdminUsers(users.users||[]);setAdminOrders(orders.orders||[])}
      }catch{}
    }
    void refreshIdentityAndAdmin()
    const timer=window.setInterval(refreshIdentityAndAdmin,5000)
    return()=>{alive=false;window.clearInterval(timer)}
  },[authStatus,authUser?.role,tab])

  const renderProfile = () => <section className="page-section clean-profile">
    <div className="profile-hero"><div className="profile-avatar-large">{firstName.slice(0,1).toUpperCase()}</div><div className="profile-identity"><span className="section-kicker">PERSONAL ACCOUNT</span><div className="profile-title-row"><h1>{firstName}</h1><div className="profile-status-badges">{(profileStats.verified_maker||referralStats.verified_maker)&&<button className="verified-maker-icon badge-trigger" title="Проверенный мейкер" aria-label="Проверенный мейкер" onClick={()=>setBadgeInfo('verified')}><VerifiedIcon size={14}/></button>}{authUser?.role==='superadmin'&&<button className="staff-badge staff-admin badge-trigger" onClick={()=>setBadgeInfo('admin')}><AdminIcon/> ADMIN</button>}{['admin','operator'].includes(authUser?.role||'')&&<button className="staff-badge staff-operator badge-trigger" onClick={()=>setBadgeInfo('team')}>◆ TEAM</button>}</div></div><div className="profile-id-row"><p className="profile-user-id">TELEGRAM ID · {userId}</p><button type="button" className="uid-copy-button" onClick={()=>walletUid&&copy(String(walletUid),'UID')} disabled={!walletUid} aria-label="Скопировать UID ZENVEX"><span>UID</span><b>{walletUid??'…'}</b><Copy size={14}/></button></div></div></div>
    <div className="profile-rank-card"><div><span className="section-kicker">ТВОЙ СТАТУС</span><b>{profileStats.level}</b><small>Репутация участника ZENVEX</small></div><div className="rank-symbol">✦</div></div>
    <div className="profile-kpi-grid"><button type="button" className="profile-turnover-kpi" onClick={()=>{setOwnTurnoverOpen(v=>!v);if(!ownTurnoverOpen)void loadOwnTurnover(7)}} aria-expanded={ownTurnoverOpen}><small>ОБОРОТ</small><b>{money(Number(profileStats.turnover_usdt||profileStats.turnover_rub/90))} USDT</b><span>{ownTurnoverOpen?'Скрыть график':'Нажми, чтобы открыть график'}</span></button><div><small>ЗАВЕРШЕНО</small><b>{profileStats.completed_orders}</b><span>Успешные операции</span></div><button type="button" className="profile-rating-kpi" onClick={()=>void openOwnReviews()} aria-label="Открыть отзывы и рейтинг"><small>РЕЙТИНГ</small><b>{profileStats.rating_count?Number(profileStats.rating_average).toFixed(1)+' ★':'—'}</b><span>Посмотреть отзывы <ChevronRight size={13}/></span></button><div><small>ПРИГЛАШЕНО</small><b>{referralCount}</b><span>Регистрации по ссылке</span></div></div>
    {ownTurnoverOpen&&<div className="public-turnover-chart own-turnover-chart"><div className="public-turnover-heading"><div><span className="section-kicker">TRADE ACTIVITY</span><h3>Мой оборот</h3></div><b>{money(ownTurnoverPoints.reduce((sum,p)=>sum+Number(p.turnover_usd||0),0))} $</b></div><div className="public-turnover-periods">{[1,7,14,30].map(days=><button type="button" key={days} className={ownTurnoverPeriod===days?'active':''} onClick={()=>void loadOwnTurnover(days)}>{days===1?'1 день':days+' дней'}</button>)}</div>{ownTurnoverLoading?<div className="public-turnover-empty">Загружаем график…</div>:ownTurnoverPoints.length?<><svg className="public-turnover-svg" viewBox="0 0 320 112" role="img" aria-label="График моего оборота в долларах"><line x1="8" y1="94" x2="312" y2="94"/><line x1="8" y1="54" x2="312" y2="54"/><line x1="8" y1="14" x2="312" y2="14"/><polyline className="public-turnover-area" points={'8,94 '+ownTurnoverPoints.map((p,i)=>{const max=Math.max(1,...ownTurnoverPoints.map(x=>Number(x.turnover_usd||0)));const x=8+(i*Math.max(1,304/(ownTurnoverPoints.length-1||1)));const y=94-(Number(p.turnover_usd||0)/max)*78;return x.toFixed(1)+','+y.toFixed(1)}).join(' ')+' 312,94'}/><polyline className="public-turnover-line" points={ownTurnoverPoints.map((p,i)=>{const max=Math.max(1,...ownTurnoverPoints.map(x=>Number(x.turnover_usd||0)));const x=8+(i*Math.max(1,304/(ownTurnoverPoints.length-1||1)));const y=94-(Number(p.turnover_usd||0)/max)*78;return x.toFixed(1)+','+y.toFixed(1)}).join(' ')}/></svg><div className="public-turnover-labels"><span>{ownTurnoverPoints[0]?.label||''}</span><span>{ownTurnoverPoints[ownTurnoverPoints.length-1]?.label||''}</span></div></>:<div className="public-turnover-empty">За этот период завершённых сделок нет</div>}</div>}
    <div className="clean-section-head"><div><span className="section-kicker">ACCOUNT & SECURITY</span><h2>Аккаунт и помощь</h2></div></div>
    <div className="profile-menu-list">
      <button onClick={()=>{setSupportMessage("");setSupportOpen(true)}}><span className="profile-menu-icon"><Headphones size={19}/></span><span><b>Поддержка ZENVEX</b><small>Связаться с командой</small></span><ChevronRight size={18}/></button>
      <button onClick={()=>setShowFaq(!showFaq)}><span className="profile-menu-icon"><CircleHelp size={19}/></span><span><b>Частые вопросы</b><small>Ответы о P2P-сделках</small></span><ChevronRight size={18}/></button>
      <button onClick={()=>showNotice('Перед сделкой сверяй имя получателя, реквизиты и сумму. Не сообщай коды и seed-фразы.')}><span className="profile-menu-icon"><ShieldCheck size={19}/></span><span><b>Безопасность</b><small>Правила защиты сделки</small></span><ChevronRight size={18}/></button>
      <button onClick={()=>showNotice('Уведомления приходят через Telegram-бота @ZENVEXagent.')}><span className="profile-menu-icon"><Bell size={19}/></span><span><b>Уведомления</b><small>Настройки Telegram</small></span><ChevronRight size={18}/></button>
    </div>
    <div className="official-bot-card"><span className="section-kicker">OFFICIAL TELEGRAM</span><b>@ZENVEXagent</b><p>Официальный бот и точка входа в Mini App.</p><a href="https://t.me/ZENVEXagent" target="_blank" rel="noreferrer">Открыть бота <ArrowRight size={15}/></a></div>
{showFaq&&<div className="inline-panel faq-panel"><b>Часто задаваемые вопросы</b><details className="faq-item"><summary>Как купить или продать USDT?</summary><p>Открой вкладку «Объявления», выбери направление и объявление. Нажми «Купить» или «Продать», укажи количество в пределах лимитов. После этого ордер появится во вкладке «Ордера».</p></details><details className="faq-item"><summary>Как создать своё объявление?</summary><p>Перейди в «Ордера», выбери «Покупаю USDT» или «Продаю USDT», укажи курс, минимальный и максимальный лимит, доступный объём и условия. Затем нажми «Опубликовать объявление».</p></details><details className="faq-item"><summary>Как удалить или приостановить объявление?</summary><p>Во вкладке «Ордера» найди своё объявление. Можно изменить его статус на «Пауза» или «Закрыть», либо удалить. Удалённое объявление исчезает с рынка, история ордеров сохраняется.</p></details><details className="faq-item"><summary>Что делать, если возник спор?</summary><p>Не подтверждай завершение, если расчёт не проверен. Напиши в поддержку через профиль и приложи номер ордера и описание ситуации. Не отправляй данные карты, коды или секретные фразы.</p></details></div>}{['admin','superadmin'].includes(authUser?.role||'')&&<div className="inline-panel admin-panel"><div className="admin-panel-heading"><span className="admin-panel-icon"><ShieldCheck size={20}/></span><div><span className="section-kicker">ZENVEX CONTROL CENTER</span><h2>Панель администратора</h2><p>Пользователи, безопасность, апелляции и поддержка — в одном месте.</p></div></div><div className="admin-toolbar"><button className="secondary-button" onClick={()=>Promise.all([apiRequest('/api/admin/users'),apiRequest('/api/admin/orders')]).then(([u,o])=>{setAdminUsers(u.users||[]);setAdminOrders(o.orders||[])}).catch(e=>showNotice('Админка: '+e.message))}>Загрузить пользователей и ордера</button><button className="secondary-button" onClick={()=>loadSupportInbox('')}>Открыть поддержку</button></div><div className="admin-overview admin-kpi-grid"><b>Пользователи: {adminUsers.length}</b><b>Ордеров: {adminOrders.length}</b><b>Оборот по завершённым: {money(adminUsers.reduce((s,u)=>s+Number(u.turnover_usdt||Number(u.turnover_rub||0)/90),0))} USDT</b></div><div className="admin-section-heading"><div><span className="section-kicker">ESCROW CONTROL</span><h3>Апелляции и споры</h3></div><span className="admin-section-count">{adminOrders.filter(o=>o.status==='disputed').length}</span></div><div className="admin-appeals-manager"><div className="list-heading"><b>Решение по спору</b><span>{adminOrders.filter(o=>o.status==='disputed').length} ОТКРЫТО</span></div><p>Пока спор открыт, зарезервированные USDT заморожены. Выбери сторону, в пользу которой принимается решение.</p>{adminOrders.filter(o=>o.status==='disputed').length?adminOrders.filter(o=>o.status==='disputed').map(o=><article className="admin-review-item admin-appeal-item" key={o.id}><div className="admin-review-item-head"><span><b>Ордер №{o.id}</b><small>Покупатель: {o.buyer_name||o.buyer_id} · Продавец: {o.seller_name||o.seller_id}</small><small>{money(Number(o.amount),4)} USDT · {money(Number(o.amount)*Number(o.price))} RUB</small></span><b className="order-state state-disputed">АПЕЛЛЯЦИЯ</b></div><small>Резерв: {o.escrow_status==='held'?'заморожен':'ошибка: резерв не удерживается'}</small><div className="admin-appeal-actions"><button className="secondary-button" disabled={adminAppealBusy!==null||o.escrow_status!=='held'} onClick={()=>void resolveAdminAppeal(o.id,'buyer')}>{adminAppealBusy===o.id?'Закрываем…':'В пользу покупателя'}</button><button className="secondary-button" disabled={adminAppealBusy!==null||o.escrow_status!=='held'} onClick={()=>void resolveAdminAppeal(o.id,'seller')}>В пользу продавца</button></div></article>):<div className="orders-empty-state">Открытых апелляций нет</div>}</div><div className="admin-section-heading"><div><span className="section-kicker">MEMBERS & PERMISSIONS</span><h3>Пользователи и доступы</h3><p>Роли, UID, статус участника и галочка мейкера.</p></div><span className="admin-section-count">{adminUsers.length}</span></div><div className="admin-users-list">{adminUsers.map(u=><div className="admin-user admin-user-expanded" key={u.telegram_id}><div className="admin-user-main"><b>{u.first_name||u.telegram_id} {u.role==='superadmin'?<button className="staff-badge staff-admin badge-trigger" onClick={()=>setBadgeInfo('admin')}>◆ ADMIN</button>:['admin','operator'].includes(u.role)?<button className="staff-badge staff-operator badge-trigger" onClick={()=>setBadgeInfo('team')}>◆ TEAM</button>:null} {(u.verified_maker_override||u.effective_verified_maker)&&<button className="verified-maker-badge badge-trigger" onClick={()=>setBadgeInfo('verified')}><VerifiedIcon/></button>}</b><span>{u.telegram_id} · UID {u.uid}</span><small>Оборот: {money(Number(u.turnover_usdt||Number(u.turnover_rub)/90))} USDT · Завершено: {u.completed_orders}</small><small>Статус: {u.effective_level||u.level_override||'Новичок'} · {u.level_override?'Назначен вручную':'Автоматически'}</small><small>Рефералы: {u.referrals} · Рейтинг: {Number(u.rating_average||0).toFixed(1)} ({u.rating_count})</small></div><div className="admin-user-controls"><select value={u.role} disabled={authUser?.role!=='superadmin'||u.role==='superadmin'} onChange={e=>apiRequest('/api/admin/users/'+u.telegram_id+'/role','POST',{role:e.target.value}).then(()=>{setAdminUsers(prev=>prev.map(x=>x.telegram_id===u.telegram_id?{...x,role:e.target.value}:x));showNotice('Роль обновлена')}).catch(err=>showNotice('Ошибка: '+err.message))}><option value="user">Пользователь</option><option value="operator">Сотрудник биржи (TEAM)</option><option value="admin">Старший сотрудник (TEAM)</option></select><select value={u.uid>=2&&u.uid<=10?'admin':'normal'} disabled={authUser?.role!=='superadmin'||u.role==='superadmin'} onChange={e=>apiRequest('/api/admin/users/'+u.telegram_id+'/admin-uid','POST',{assigned:e.target.value==='admin'}).then(r=>{setAdminUsers(prev=>prev.map(x=>x.telegram_id===u.telegram_id?{...x,uid:Number(r.uid)}:x));showNotice(e.target.value==='admin'?'Админский UID выдан: '+r.uid:'Админский UID отозван. Новый UID: '+r.uid)}).catch(err=>showNotice('Не удалось изменить UID: '+(err.message==='ADMIN_UID_POOL_FULL'?'Все админские UID 2–10 уже заняты':err.message)))}><option value="normal">Обычный UID</option><option value="admin">Админский UID (2–10)</option></select><select value={u.level_override||'auto'} disabled={authUser?.role!=='superadmin'} onChange={e=>apiRequest('/api/admin/users/'+u.telegram_id+'/level','POST',{level:e.target.value==='auto'?null:e.target.value}).then(()=>{setAdminUsers(prev=>prev.map(x=>x.telegram_id===u.telegram_id?{...x,level_override:e.target.value==='auto'?null:e.target.value}:x));showNotice('Статус обновлён')}).catch(err=>showNotice('Ошибка статуса: '+err.message))}><option value="auto">Автостатус</option><option value="Новичок">Новичок</option><option value="Опытный">Опытный</option><option value="Эксперт">Эксперт</option><option value="VIP">VIP</option></select><select value={u.verified_maker_override?'verified':'standard'} disabled={authUser?.role!=='superadmin'} onChange={e=>apiRequest('/api/admin/users/'+u.telegram_id+'/verified-maker','POST',{verified_maker:e.target.value==='verified'}).then(()=>{setAdminUsers(prev=>prev.map(x=>x.telegram_id===u.telegram_id?{...x,verified_maker_override:e.target.value==='verified'}:x));showNotice('Статус мейкера обновлён')}).catch(err=>showNotice('Ошибка статуса: '+err.message))}><option value="standard">Без галочки</option><option value="verified">✓ Проверенный мейкер</option></select></div></div>)}</div><div className="admin-review-manager">
      <div className="admin-section-heading"><div><span className="section-kicker">REPUTATION</span><h3>Управление отзывами</h3></div><span className="admin-section-count">{adminReviews.length}</span></div><div className="list-heading"><b>Отзывы пользователей</b><span>{adminReviews.length} ОТЗЫВОВ</span></div>
      <p>Выбери пользователя, чтобы посмотреть опубликованные отзывы и удалить конкретный комментарий.</p>
      <select className="market-input" value={adminReviewUserId} onChange={e=>{setAdminReviewUserId(e.target.value);setAdminReviewUser(null);setAdminReviews([])}}><option value="">Выбери пользователя</option>{adminUsers.map(u=><option key={u.telegram_id} value={u.telegram_id}>{u.first_name||'Пользователь'} · {u.telegram_id}</option>)}</select>
      <button className="secondary-button" disabled={!adminReviewUserId||adminReviewsLoading} onClick={()=>void loadAdminReviews()}>{adminReviewsLoading?'Загружаем…':'Показать отзывы'}</button>
      {adminReviewUser&&<div className="admin-review-user"><b>{adminReviewUser.first_name||'Пользователь'}</b><small>Telegram ID: {adminReviewUser.telegram_id}</small></div>}
      {adminReviews.map(review=><article className="admin-review-item" key={review.id}>
        <div className="admin-review-item-head"><span><b>{review.rater_name||'Участник'}</b><small>Ордер №{review.order_id} · {dateTime(new Date(review.created_at).getTime())}</small></span><b className="admin-review-stars">{'★'.repeat(Number(review.score))}</b></div>
        <p>{review.comment||'Без комментария'}</p>
        <button className="admin-review-delete" disabled={adminReviewDeleting!==null} onClick={()=>void deleteAdminReview(review)}>{adminReviewDeleting===review.id?'Удаляем…':'Удалить отзыв'}</button>
      </article>)}
      {adminReviewUser&&!adminReviews.length&&!adminReviewsLoading&&<div className="empty-state">У этого пользователя пока нет опубликованных отзывов.</div>}
    </div><div className="admin-section-heading"><div><span className="section-kicker">CUSTOMER CARE</span><h3>Поддержка · входящие</h3></div><span className="admin-section-count">{supportInbox.length}</span></div><div className="list-heading"><b>Диалоги</b><span>{supportInbox.length} ДИАЛОГОВ</span></div><div className="support-admin-tools"><input className="market-input" value={supportSearch} onChange={e=>setSupportSearch(e.target.value)} onKeyDown={e=>e.key==='Enter'&&loadSupportInbox()} placeholder="Telegram ID или имя"/><button className="secondary-button" onClick={()=>loadSupportInbox()} disabled={supportAdminLoading}>{supportAdminLoading?'Загрузка…':'Найти'}</button><button className="secondary-button" onClick={()=>loadSupportInbox('')}>Все</button></div><div className="support-inbox-list">{supportInbox.map(c=><button className={'support-conversation '+(supportTarget?.telegram_id===c.telegram_id?'selected':'')} key={c.telegram_id} onClick={()=>openSupportThread(c)}><span><b>{c.first_name||'Пользователь'}</b><small>ID: {c.telegram_id} · {c.message_count} сообщ.</small><small>{c.last_direction==='in'?'Входящее: ':'Ответ: '}{c.last_message}</small></span><ChevronRight size={16}/></button>)}{supportInbox.length===0&&<div className="empty-state">Загрузи входящие обращения или найди пользователя по ID или имени.</div>}</div>{supportTarget&&<div className="support-thread"><div className="support-thread-head"><b>Диалог: {supportTarget.first_name}</b><small>ID: {supportTarget.telegram_id}</small></div><div className="support-thread-messages">{supportThread.map(m=><div className={'support-bubble '+(m.direction==='out'?'out':'in')} key={m.id}><small>{m.direction==='out'?'Поддержка':'Пользователь'} · {dateTime(new Date(m.created_at).getTime())}</small><p>{m.message}</p></div>)}</div><textarea className="market-input" rows={3} value={supportReply} onChange={e=>setSupportReply(e.target.value)} placeholder="Напиши ответ пользователю…"/><button className="primary-button" disabled={!supportReply.trim()} onClick={sendSupportReply}>Ответить в Telegram</button><button className="secondary-button" onClick={()=>copy('/reply '+supportTarget.telegram_id+' ','Команду ответа')}>Скопировать команду для бота</button></div>}<div className="admin-section-heading"><div><span className="section-kicker">TRADE MONITOR</span><h3>Последние ордера</h3></div><span className="admin-section-count">{adminOrders.length}</span></div>{adminOrders.map(o=><div className="admin-order-row" key={o.id}><b>#{o.id} · {money(Number(o.amount))} USDT</b><span>{o.buyer_name||o.buyer_id} → {o.seller_name||o.seller_id}</span><small>{money(Number(o.price))} ₽ · {o.status} · {dateTime(new Date(o.created_at).getTime())}</small><select value={o.status} onChange={e=>apiRequest('/api/orders/'+o.id+'/status','POST',{status:e.target.value}).then(()=>apiRequest('/api/admin/orders')).then(r=>{setAdminOrders(r.orders||[]);showNotice('Статус ордера обновлён')}).catch(err=>showNotice('Ошибка ордера: '+err.message))}><option value="created">Создан</option><option value="accepted">В работе</option><option value="completed">Завершён</option><option value="cancelled">Отменён</option><option value="disputed">Спор</option></select></div>)}</div>}<div className="disclaimer-card"><LogOut size={18}/><p>Не вводи seed-фразы, пароли, данные банковских карт или другую платёжную информацию.</p></div></section>

  return <main className={"app-shell"+(walletInputFocused?" wallet-input-active":"")}><header className="topbar"><button className="brand brand-button" onClick={()=>setTab('Обмен')}><BrandMark variant={brandVariant} className="brand-logo-mark" size={44}/><span className="brand-wordmark"><b>ZENVEX</b><small>CRYPTO EXCHANGE</small></span></button><div className="top-actions"><span className="demo-pill"><span/> ONLINE</span><button className="icon-button" aria-label="Уведомления" onClick={()=>showNotice('Новых уведомлений нет')}><Bell size={18}/></button></div></header>
    {tab==='Обмен'&&(walletAction?renderWalletAction():renderExchange())}{tab==='Ордера'&&renderOrders()}{tab==='Объявления'&&renderMarket()}{tab==='Рефералы'&&renderReferrals()}{tab==='Профиль'&&renderProfile()}
    {!walletInputFocused&&<footer className="footer-note">ZENVEX <span>•</span> USDT / RUB</footer>}
    {!walletInputFocused&&<nav className="bottom-nav" aria-label="Основная навигация">{navItems.map(({label,icon:Icon})=><button key={label} className={tab===label?'active':''} aria-current={tab===label?'page':undefined} onClick={()=>{setTab(label);setWalletAction(null);setShowFaq(false)}}><Icon size={19}/><span>{label==='Объявления'?'P2P':label}</span></button>)}</nav>}


    {orderOffer&&createPortal(<div className="zenvex-modal-backdrop order-amount-backdrop" onClick={()=>setOrderOffer(null)}><section className="zenvex-order-amount-modal" onClick={e=>e.stopPropagation()}>
      <button className="zenvex-modal-close" onClick={()=>setOrderOffer(null)} aria-label="Закрыть"><X size={18}/></button>
      <span className="section-kicker">ZENVEX · P2P ORDER</span><h2>{orderOffer.side==='sell'?'Купить USDT':'Продать USDT'}</h2><p className="order-amount-subtitle">Предложение от {orderOffer.owner_name||'Участник ZENVEX'}</p>
      <div className="order-amount-rate"><span>Курс за 1 USDT</span><b>{money(Number(orderOffer.price),2)} RUB</b></div>
      <label className="order-amount-label">Сумма в RUB</label><input className="market-input order-rub-input" value={orderRubAmount} onChange={e=>setOrderRubAmount(e.target.value)} inputMode="decimal" placeholder="Введи сумму в рублях"/>
      <div className="order-amount-conversion"><span>Ты получишь / передашь</span><b>{Number(orderRubAmount.replace(',','.'))>0?money(Number((Number(orderRubAmount.replace(',','.'))/Number(orderOffer.price)).toFixed(6)),4)+' USDT':'— USDT'}</b></div>
      <p className="order-amount-limits">Лимиты: {money(Number(orderOffer.min_amount)*Number(orderOffer.price),0)} – {money(Math.min(Number(orderOffer.max_amount),Number(orderOffer.available_amount))*Number(orderOffer.price),0)} RUB · доступно {money(Number(orderOffer.available_amount),4)} USDT</p>
      <button className="primary-button" disabled={orderSubmitting||!orderRubAmount.trim()} onClick={submitServerOrder}>{orderSubmitting?'Создаём ордер…':'Создать ордер'} <ArrowRight size={16}/></button>
      <p className="order-detail-disclaimer">Создание ордера не означает оплату. Сумма и статус будут видны в карточке сделки.</p>
    </section></div>,document.body)}
    {selectedOrder&&<div className="zenvex-modal-backdrop order-detail-backdrop" onClick={()=>setSelectedOrder(null)}><section className="zenvex-order-detail order-chat-first" onClick={e=>e.stopPropagation()}>
      <div className="order-chat-topbar"><div className="order-chat-order-heading"><small>ZENVEX · P2P ORDER</small><b>Ордер №{selectedOrder.id}</b><em>{selectedOrder.status==='created'?'Ожидает принятия':selectedOrder.status==='accepted'?'Ожидает оплаты':selectedOrder.status==='paid'?(selectedOrder.cancel_requested_at?'Запрос отмены':'Ожидает перевода'):selectedOrder.status==='completed'?'Завершён':selectedOrder.status==='cancelled'?'Отменён':'Апелляция'}</em></div><button className="zenvex-modal-close order-chat-close" onClick={()=>setSelectedOrder(null)} aria-label="Закрыть"><X size={18}/></button></div><div className="order-detail-summary"><div><small>Сумма RUB</small><b>{money(Number(selectedOrder.amount)*Number(selectedOrder.price))} RUB</b></div><div><small>Курс</small><b>{money(Number(selectedOrder.price))} RUB</b></div><div><small>Количество</small><b>{money(Number(selectedOrder.amount),4)} USDT</b></div></div>
      <div className="order-detail-participants"><span>Контрагент</span><b>{selectedOrder.counterparty_name||'Контрагент'}</b></div>
      <div className="order-detail-timeline"><b>Статус сделки</b><p>{selectedOrder.status==='created'?'Ордер создан. Продавец должен принять заявку.':selectedOrder.status==='accepted'?'Ордер принят. Покупатель может отметить отправку оплаты.':selectedOrder.status==='paid'?'Покупатель отметил отправку оплаты. Ожидается перевод RUB и подтверждение получения продавцом. 45-минутный срок оплаты больше не действует.':selectedOrder.status==='completed'?'Сделка отмечена завершённой обеими сторонами.':selectedOrder.status==='cancelled'?'Ордер отменён.':'Открыта апелляция. Дождись ответа команды поддержки.'}</p></div>
      <div className="order-detail-actions">
        {selectedOrder.status==='created'&&selectedOrder.seller_id===authUser?.id&&<button className="order-action-primary" disabled={orderActionBusy} onClick={()=>performOrderAction('accept')}>Принять ордер</button>}
        {selectedOrder.status==='accepted'&&selectedOrder.buyer_id===authUser?.id&&<button className="order-action-primary" disabled={orderActionBusy} onClick={()=>performOrderAction('mark_paid')}>Я отправил оплату</button>}
        {selectedOrder.status==='paid'&&!selectedOrder.cancel_requested_at&&selectedOrder.seller_id===authUser?.id&&<button className="order-action-primary" disabled={orderActionBusy} onClick={()=>performOrderAction('complete')}>Подтвердить получение RUB</button>}
        {selectedOrder.status==='completed'&&!selectedOrder.rated_by_me&&<button className="order-action-primary" onClick={()=>{openRatingModal(selectedOrder)}}>Оставить отзыв о контрагенте ★</button>}{selectedOrder.status==='completed'&&selectedOrder.rated_by_me&&<p className="rating-sent">Ты уже оставил отзыв по этому ордеру ✓</p>}
        {['created','accepted'].includes(selectedOrder.status)&&selectedOrder.buyer_id===authUser?.id&&!selectedOrder.cancel_requested_at&&<button className="order-action-danger" disabled={orderActionBusy} onClick={()=>performOrderAction('cancel')}>Отменить ордер</button>}
        {['accepted','paid'].includes(selectedOrder.status)&&!selectedOrder.cancel_requested_at&&<button className="order-action-danger" disabled={orderActionBusy} onClick={()=>performOrderAction('cancel_request')}>Предложить отмену ордера</button>}
        {['accepted','paid'].includes(selectedOrder.status)&&selectedOrder.cancel_requested_at&&<div className="order-detail-timeline"><b>{selectedOrder.cancel_requested_by===authUser?.id?'Запрос на отмену отправлен':'Контрагент запросил отмену'}</b><p>{selectedOrder.cancel_requested_by===authUser?.id?'Ожидаем ответ второй стороны.':'Подтверди отмену, если согласен, или отклони запрос — тогда сделка продолжится.'}</p><p><strong>Автоотмена через {(()=>{const left=Math.max(0,new Date(selectedOrder.cancel_request_expires_at||'').getTime()-orderClockNow);const h=Math.floor(left/3600000),m=Math.floor((left%3600000)/60000),s=Math.floor((left%60000)/1000);return h+'ч '+m+'м '+s+'с'})()}</strong></p>{selectedOrder.cancel_requested_by!==authUser?.id&&<div className="order-detail-actions"><button className="order-action-primary" disabled={orderActionBusy} onClick={()=>performOrderAction('cancel_approve')}>Принять отмену</button><button className="order-action-quiet" disabled={orderActionBusy} onClick={()=>performOrderAction('cancel_reject')}>Отказаться от отмены</button></div>}</div>}
        {['created','accepted','paid'].includes(selectedOrder.status)&&<button className="order-action-quiet" disabled={orderActionBusy} onClick={()=>performOrderAction('appeal')}>Подать апелляцию</button>}{selectedOrder.status==='disputed'&&selectedOrder.appeal_opened_by===authUser?.id&&<button className="order-action-primary appeal-close-own" disabled={orderActionBusy} onClick={()=>performOrderAction('appeal_close')}>Закрыть мою апелляцию · Продолжить ордер</button>}{selectedOrder.status==='disputed'&&authUser?.role==='superadmin'&&<div className="admin-appeal-actions order-appeal-resolution"><button className="order-action-primary" disabled={orderActionBusy} onClick={()=>void resumeAdminAppeal(selectedOrder.id)}>Вернуть в работу</button><button className="order-action-danger" disabled={adminAppealBusy!==null} onClick={()=>void resolveAdminAppeal(selectedOrder.id,'buyer')}>Решить в пользу покупателя</button><button className="order-action-danger" disabled={adminAppealBusy!==null} onClick={()=>void resolveAdminAppeal(selectedOrder.id,'seller')}>Решить в пользу продавца</button></div>}
      </div>
      <div className="order-detail-chat"><div className="order-chat-heading"><b>Чат сделки</b><span>Только участники ордера</span></div><div className="order-chat-messages">{orderMessages.length===0?<div className="order-chat-empty">Сообщений пока нет. Напиши контрагенту здесь.</div>:orderMessages.map(m=><div className={'order-chat-message '+(m.sender_id===authUser?.id?'mine':'theirs')} key={m.id}><small>{m.sender_id===authUser?.id?'Вы':'Контрагент'} · {dateTime(new Date(m.created_at).getTime())}</small><p>{m.message}</p></div>)}</div><div className="order-chat-compose"><input value={orderMessageDraft} onChange={e=>setOrderMessageDraft(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();void sendOrderMessage()}}} maxLength={2000} placeholder="Сообщение контрагенту…"/><button onClick={()=>void sendOrderMessage()} disabled={orderChatSending||!orderMessageDraft.trim()}><ArrowRight size={18}/></button></div></div>
      <p className="order-detail-disclaimer">Подтверждай получение оплаты только после фактического зачисления средств на свой счёт.</p>
    </section></div>}
    {publicProfile&&createPortal(<div className="zenvex-modal-backdrop public-profile-backdrop" onClick={()=>setPublicProfile(null)}><section className="zenvex-profile-modal public-profile-modal" onClick={e=>e.stopPropagation()}><button className="zenvex-modal-close" onClick={()=>setPublicProfile(null)} aria-label="Закрыть"><X size={18}/></button>{publicProfile.loading||profileLoading?<div className="empty-state">Загружаем профиль…</div>:publicProfile.error?<div className="empty-state">{publicProfile.error}</div>:<><div className="public-profile-head"><div className="profile-avatar-large">{(publicProfile.first_name||'U').slice(0,1).toUpperCase()}</div><div className="public-profile-identity"><span className="section-kicker">ZENVEX MEMBER</span><h2 className="public-profile-name">{publicProfile.first_name||'Участник'}{publicProfile.verified_maker&&<button className="verified-maker-icon badge-trigger" title="Проверенный мейкер" aria-label="Проверенный мейкер" onClick={()=>setBadgeInfo('verified')}><VerifiedIcon size={18}/></button>}{publicProfile.role==='superadmin'&&<button className="staff-badge staff-admin badge-trigger" onClick={()=>setBadgeInfo('admin')}><AdminIcon/> ADMIN</button>}{['admin','operator'].includes(publicProfile.role)&&<button className="staff-badge staff-operator badge-trigger" onClick={()=>setBadgeInfo('team')}>◆ TEAM</button>}</h2><p>Участник ZENVEX</p></div></div><div className="profile-rank-card"><div><span className="section-kicker">СТАТУС УЧАСТНИКА</span><b>{publicProfile.level}</b></div></div><div className="profile-kpi-grid"><button type="button" className="public-turnover-kpi" onClick={()=>{const el=document.getElementById('public-turnover-chart');el?.scrollIntoView({behavior:'smooth',block:'center'})}}><small>ОБОРОТ · USD</small><b>{money(Number(publicProfile.turnover_usdt||0))} $</b><span>Нажми, чтобы открыть график</span></button><div><small>ЗАВЕРШЕНО</small><b>{publicProfile.completed_orders}</b></div><div><small>РЕЙТИНГ</small><b>{publicProfile.rating_count?Number(publicProfile.rating_average).toFixed(1)+' ★':'—'}</b></div><div><small>АКТИВНЫЕ ПАРТНЁРЫ</small><b>{publicProfile.active_referrals}</b></div></div><div className="public-turnover-chart" id="public-turnover-chart"><div className="public-turnover-heading"><div><span className="section-kicker">TRADE ACTIVITY</span><h3>Оборот за период</h3></div><b>{money(publicProfileTurnover.reduce((sum,p)=>sum+Number(p.turnover_usd||0),0))} $</b></div><div className="public-turnover-periods">{[1,7,14,30].map(days=><button type="button" key={days} className={publicProfilePeriod===days?'active':''} onClick={()=>{setPublicProfilePeriod(days);if(publicProfile.telegram_id)void loadPublicProfileTurnover(publicProfile.telegram_id,days)}}>{days===1?'1 день':days+' дней'}</button>)}</div>{publicProfileTurnoverLoading?<div className="public-turnover-empty">Загружаем график…</div>:publicProfileTurnover.length?<><svg className="public-turnover-svg" viewBox="0 0 320 112" role="img" aria-label="График оборота в долларах"><line x1="8" y1="94" x2="312" y2="94"/><line x1="8" y1="54" x2="312" y2="54"/><line x1="8" y1="14" x2="312" y2="14"/><polyline className="public-turnover-area" points={'8,94 '+publicProfileTurnover.map((p,i)=>{const max=Math.max(1,...publicProfileTurnover.map(x=>Number(x.turnover_usd||0)));const x=8+(i*Math.max(1,304/(publicProfileTurnover.length-1||1)));const y=94-(Number(p.turnover_usd||0)/max)*78;return x.toFixed(1)+','+y.toFixed(1)}).join(' ')+' 312,94'}/><polyline className="public-turnover-line" points={publicProfileTurnover.map((p,i)=>{const max=Math.max(1,...publicProfileTurnover.map(x=>Number(x.turnover_usd||0)));const x=8+(i*Math.max(1,304/(publicProfileTurnover.length-1||1)));const y=94-(Number(p.turnover_usd||0)/max)*78;return x.toFixed(1)+','+y.toFixed(1)}).join(' ')}/></svg><div className="public-turnover-labels"><span>{publicProfileTurnover[0]?.label||''}</span><span>{publicProfileTurnover[publicProfileTurnover.length-1]?.label||''}</span></div></>:<div className="public-turnover-empty">За этот период завершённых сделок нет</div>}</div><div className="public-profile-reviews"><h3>Отзывы участников</h3>{(publicProfile.reviews||[]).length?publicProfile.reviews.map((r:any)=><article className="public-review" key={r.order_id+'-'+r.created_at}><div><b>{r.rater_name||'Участник'}</b><span>{'★'.repeat(Number(r.score))}</span></div><small>Ордер №{r.order_id} · {dateTime(new Date(r.created_at).getTime())}</small>{r.comment&&<p>{r.comment}</p>}</article>):<p className="public-reviews-empty">Пока нет отзывов</p>}</div><div className="public-profile-footer">Участник ZENVEX · профиль открыт из P2P-сделки</div></>}</section></div>,document.body)}
    {ownReviewsOpen&&createPortal(<div className="zenvex-modal-backdrop" onClick={()=>setOwnReviewsOpen(false)}><section className="zenvex-profile-modal own-reviews-modal" onClick={e=>e.stopPropagation()}><button className="zenvex-modal-close" onClick={()=>setOwnReviewsOpen(false)} aria-label="Закрыть"><X size={18}/></button><span className="section-kicker">ZENVEX · YOUR REPUTATION</span><h2>Мой рейтинг</h2><div className="own-reviews-summary"><b>{profileStats.rating_count?Number(profileStats.rating_average).toFixed(1)+' ★':'—'}</b><span>{profileStats.rating_count} {profileStats.rating_count===1?'отзыв':profileStats.rating_count>=2&&profileStats.rating_count<=4?'отзыва':'отзывов'}</span></div><div className="public-profile-reviews"><h3>Отзывы участников</h3>{ownReviewsLoading?<div className="empty-state">Загружаем отзывы…</div>:ownReviews.length?ownReviews.map(review=><article className="public-review" key={review.id}><div><b>{review.rater_name||'Участник'}</b><span>{'★'.repeat(Number(review.score))}</span></div><small>Ордер №{review.order_id} · {dateTime(new Date(review.created_at).getTime())}</small>{review.comment&&<p>{review.comment}</p>}</article>):<p className="public-reviews-empty">Пока нет отзывов</p>}</div></section></div>,document.body)}
    {walletContactsOpen&&createPortal(<div className="zenvex-modal-backdrop wallet-contacts-backdrop" onClick={()=>setWalletContactsOpen(false)}><section className="zenvex-profile-modal wallet-contacts-modal" onClick={e=>e.stopPropagation()}><button className="zenvex-modal-close" onClick={()=>setWalletContactsOpen(false)} aria-label="Закрыть"><X size={18}/></button><span className="section-kicker">ZENVEX · ADDRESS BOOK</span><h2>Доверенные UID</h2><p className="order-amount-subtitle">Сохрани UID получателей, которым доверяешь. Выбери запись — UID автоматически подставится в форму перевода.</p>{walletContactsLoading?<div className="empty-state">Загружаем адресную книгу…</div>:walletContacts.length===0?<div className="wallet-contacts-empty"><BookUser size={28}/><b>Адресная книга пока пуста</b><span>Введи UID получателя и нажми «Добавить UID в доверенные».</span></div>:<div className="wallet-contacts-list">{walletContacts.map(contact=><div className="wallet-contact-item" key={contact.uid}><button type="button" className="wallet-contact-select" onClick={()=>{setWalletTransferUid(String(contact.uid));setWalletContactsOpen(false);showNotice('UID '+contact.uid+' выбран')}}><span className="wallet-contact-avatar">{(contact.first_name||'U').slice(0,1).toUpperCase()}</span><span><b>{contact.first_name||'Пользователь ZENVEX'}</b><small>UID {contact.uid} · найден в ZENVEX</small></span><Check size={17}/></button><button type="button" className="wallet-contact-remove" onClick={()=>void removeWalletContact(contact.uid)} aria-label="Удалить UID"><X size={16}/></button></div>)}</div>}<div className="wallet-contacts-foot"><ShieldCheck size={15}/> Адресная книга личная. Всегда проверяй UID и сумму перед отправкой.</div></section></div>,document.body)}
    {ratingOrder&&createPortal(<div className="zenvex-modal-backdrop rating-modal-backdrop" onClick={()=>!ratingBusy&&setRatingOrder(null)}><section className="zenvex-order-amount-modal rating-modal" onClick={e=>e.stopPropagation()}><button className="zenvex-modal-close" onClick={()=>setRatingOrder(null)} aria-label="Закрыть"><X size={18}/></button><span className="section-kicker">ZENVEX · TRADE REVIEW</span><h2>Оценить сделку №{ratingOrder.id}</h2><p className="order-amount-subtitle">Отзыв можно оставить только после успешного завершения сделки. Каждый участник оценивает контрагента отдельно.</p><div className="rating-score-picker">{[1,2,3,4,5].map(n=><button type="button" key={n} className={ratingScore>=n?'active':''} onClick={()=>setRatingScore(n)}>★</button>)}</div><textarea className="market-input" rows={4} maxLength={500} value={ratingComment} onChange={e=>setRatingComment(e.target.value)} placeholder="Расскажи о своём опыте (необязательно)…"/><label className="rating-anonymous-toggle"><span className="rating-anonymous-copy"><b>Оставить анонимно</b><small>В профиле будет показано «Анонимный пользователь»</small></span><input type="checkbox" checked={ratingAnonymous} onChange={e=>setRatingAnonymous(e.target.checked)}/><span className="rating-toggle-track"/></label><button className="primary-button" disabled={ratingBusy} onClick={()=>void submitOrderRating()}>{ratingBusy?'Отправляем…':'Опубликовать отзыв'} <ArrowRight size={16}/></button></section></div>,document.body)}
    {badgeInfo&&createPortal(<div className="zenvex-modal-backdrop badge-modal-backdrop" onClick={()=>setBadgeInfo(null)}><section className="zenvex-badge-modal" onClick={e=>e.stopPropagation()}><button className="zenvex-modal-close" onClick={()=>setBadgeInfo(null)} aria-label="Закрыть"><X size={18}/></button><div className={'badge-modal-icon '+(badgeInfo==='verified'?'verified':'admin')}>{badgeInfo==='verified'?<VerifiedIcon size={34}/>:badgeInfo==='admin'?<AdminIcon size={34}/>:<ShieldCheck size={34}/>}</div><span className="section-kicker">ZENVEX ACCOUNT BADGE</span><h2>{badgeInfo==='verified'?'Проверенный мейкер':badgeInfo==='admin'?'Главный администратор ZENVEX':'Команда ZENVEX'}</h2><p>{badgeInfo==='verified'?'Галочка означает, что участник — проверенный мейкер ZENVEX. Она подтверждает статус участника партнёрской программы и может быть выдана главным администратором вручную либо получена автоматически по условиям программы.':' '}{badgeInfo==='admin'?'Значок ADMIN принадлежит главному администратору биржи — владельцу проекта. Это главный управляющий аккаунт, а не обычная роль сотрудника.':''}{badgeInfo==='team'?'Значок TEAM означает, что пользователь — сотрудник биржи ZENVEX. Это член команды поддержки или операционной команды, а не главный администратор и не проверенный мейкер.':''}</p><button className="secondary-button" onClick={()=>setBadgeInfo(null)}>Понятно</button></section></div>,document.body)}
    {supportOpen&&tab==='Профиль'&&<div className="zenvex-modal-backdrop support-modal-backdrop" onClick={()=>setSupportOpen(false)}><section className="zenvex-order-amount-modal support-modal" onClick={e=>e.stopPropagation()}><button className="zenvex-modal-close" onClick={()=>setSupportOpen(false)} aria-label="Закрыть"><X size={18}/></button><span className="section-kicker">ZENVEX · ONLINE SUPPORT</span><h2>Поддержка онлайн</h2><p className="order-amount-subtitle">Опиши вопрос — обращение попадёт команде поддержки.</p><textarea className="market-input support-message-input" rows={5} autoFocus value={supportMessage} onChange={e=>setSupportMessage(e.target.value)} placeholder="Напиши сообщение..."/><button className="primary-button support-send-button" disabled={supportSending} onClick={sendSupport}>{supportSending?'Отправляем…':'Отправить обращение'} <ArrowRight size={16}/></button></section></div>}
    {notice&&<div className="toast-panel" role="status"><Check size={15}/>{notice}</div>}
  </main>
}
export default App
