import { useState } from 'react'
import { Bell, ChevronDown, ChevronRight, Copy, Eye, EyeOff, ArrowDownToLine, ArrowUpFromLine, ArrowDownUp, Wallet, Clock3, Home, UserRound, ShieldCheck, Headphones, Layers3, CreditCard, CircleHelp, Check, Star, Menu, ClipboardList, Coins } from 'lucide-react'

type Screen = 'p2p' | 'wallet' | 'orders' | 'order' | 'notifications' | 'profile'
const nav = [
  { id: 'p2p' as Screen, label: 'P2P', icon: Home },
  { id: 'wallet' as Screen, label: 'Кошелёк', icon: Wallet },
  { id: 'orders' as Screen, label: 'Ордера', icon: ClipboardList },
  { id: 'notifications' as Screen, label: 'Уведомления', icon: Bell },
  { id: 'profile' as Screen, label: 'Профиль', icon: UserRound },
]
function Brand({ bell = true }: { bell?: boolean }) {
  return <div className="brandbar"><span className="brand-back" /><span className="brand">ZENVEX</span>{bell && <button className="bell" aria-label="Уведомления"><Bell size={17}/><i /></button>}</div>
}
function Status() { return <div className="status"><b>18:42</b><span className="status-icons"><i className="signal"/><i className="wifi"/><i className="battery"/></span></div> }
function BottomNav({ active, onChange }: { active: Screen; onChange?: (s: Screen) => void }) {
  return <div className="bottom-nav">{nav.map(({id,label,icon:Icon})=><button key={id} className={active===id?'active':''} onClick={()=>onChange?.(id)}><Icon size={17} strokeWidth={1.8}/><span>{label}</span></button>)}</div>
}
function P2P() {
  const [side,setSide]=useState<'buy'|'sell'>('buy')
  return <section className="screen p2p-screen">
    <Brand/><div className="screen-heading"><h1>P2P</h1><p>Покупка и продажа USDT за RUB</p></div>
    <div className="segmented"><button className={side==='buy'?'selected':''} onClick={()=>setSide('buy')}>Купить</button><button className={side==='sell'?'selected':''} onClick={()=>setSide('sell')}>Продать</button></div>
    <div className="filters"><button>Сумма <ChevronDown size={12}/></button><button>Способ оплаты <ChevronDown size={12}/></button><button>Курс <ChevronDown size={12}/></button></div>
    <div className="offers">
      {[{letter:'A',name:'AlphaTrade',rate:'4,98',deals:'99,7%',price:'92,50',limit:'5 000 – 500 000 ₽'},{letter:'Z',name:'ZenvexUser',rate:'4,96',deals:'99,5%',price:'92,60',limit:'10 000 – 1 000 000 ₽'},{letter:'K',name:'KryptoMan',rate:'4,93',deals:'99,2%',price:'92,70',limit:'3 000 – 300 000 ₽'}].map((o,i)=><article className="offer" key={o.name}>
        <div className="offer-top"><div className="avatar">{o.letter}</div><div className="seller"><b>{o.name} <Verified/></b><small><Star size={11} fill="currentColor"/> {o.rate} <span> | </span>{o.deals} сделок</small></div><strong className="price">{o.price} ₽</strong></div>
        <div className="offer-bottom"><div><span>Лимит: {o.limit}</span><span>Оплата: Перевод по реквизитам</span></div><button className="small-primary">{side==='buy'?'Купить USDT':'Продать USDT'}</button></div>
      </article>)}
    </div><BottomNav active="p2p"/>
  </section>
}
function Verified(){return <svg className="verified" viewBox="0 0 16 16" aria-label="Проверен"><circle cx="8" cy="8" r="8" fill="#159be8"/><path d="m4 8 2.5 2.4L12 5.5" fill="none" stroke="white" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>}
function Order() {
  return <section className="screen order-screen">
    <Brand bell={false}/><div className="order-title"><span className="back-chevron">‹</span><div><h2>Ордер #842736</h2></div><span className="share">♧</span></div>
    <div className="waiting"><div className="wait-row"><div className="mini-icon"><CreditCard size={16}/></div><div className="wait-copy"><b>Ожидает оплаты</b><small>Оплатите ордер в течение</small></div><strong>14:58</strong></div><div className="progress"><i/></div><div className="summary"><div><span>Сумма к оплате</span><b>92 500,00 ₽</b></div><div><span>Вы получите</span><b>1 000,00 USDT</b></div><div><span>Курс</span><b>92,50 ₽</b></div></div></div>
    <div className="counterparty"><div className="avatar muted"><UserRound size={17}/></div><div><b>AlphaTrade <Verified/></b><small><Star size={11} fill="currentColor"/> 4,98 <span> | </span>99,7% сделок</small></div><ChevronRight size={17}/></div>
    <h3 className="subheading">Реквизиты для оплаты</h3>
    <div className="details"><div><span><CreditCard size={14}/> Карта **** 4821</span><Copy size={14}/></div><div><span>Получатель: Иван А. С.</span><Copy size={14}/></div></div>
    <button className="primary wide">Я оплатил</button><button className="secondary wide"><span>▢</span> Открыть чат</button>
    <h3 className="subheading timeline-title">Хронология сделки</h3><div className="timeline"><div className="step done"><i/><b>Ордер создан</b><small>Сегодня, 18:42</small></div><div className="step"><i/><b>Ожидает вашей оплаты</b></div><div className="step"><i/><b>Подтверждение получения USDT</b></div></div>
    <BottomNav active="order"/>
  </section>
}

function OrdersScreen() {
  const orders = [
    {id:'#842736',type:'Покупка USDT',date:'Сегодня, 18:42',amount:'1 000,00 USDT',rub:'92 500,00 ₽',status:'Ожидает оплаты',tone:'pending'},
    {id:'#842701',type:'Продажа USDT',date:'12 дек, 14:20',amount:'500,00 USDT',rub:'46 250,00 ₽',status:'Завершён',tone:'done'},
    {id:'#842655',type:'Покупка USDT',date:'10 дек, 19:14',amount:'200,00 USDT',rub:'18 500,00 ₽',status:'Завершён',tone:'done'},
  ]
  return <section className="screen orders-screen">
    <Brand/><div className="screen-heading"><h1>Ордера</h1><p>Ваши P2P-ордера и их статусы</p></div>
    <div className="orders-tabs"><button className="selected">Все</button><button>Активные</button><button>Завершённые</button></div>
    <div className="orders-list">{orders.map(o=><article className="order-card" key={o.id}>
      <div className="order-card-head"><b>Ордер {o.id}</b><span className={o.tone}>{o.status}</span></div>
      <div className="order-card-type"><span className="order-card-icon"><ArrowDownUp size={17}/></span><div><b>{o.type}</b><small>{o.date}</small></div></div>
      <div className="order-card-data"><div><small>Количество</small><b>{o.amount}</b></div><div><small>Сумма сделки</small><b>{o.rub}</b></div></div>
      <button className="order-card-action">Подробнее <ChevronRight size={15}/></button>
    </article>)}</div>
    <BottomNav active="orders"/>
  </section>
}

function WalletScreen() {
  const [hidden,setHidden]=useState(false)
  return <section className="screen wallet-screen">
    <Brand/><div className="screen-heading"><h1>Кошелёк</h1><p>Ваш баланс и операции</p></div>
    <div className="balance-card"><div className="balance-label"><span><span className="coin-icon"><Coins size={22} strokeWidth={1.8}/></span> Баланс USDT</span><button onClick={()=>setHidden(!hidden)} aria-label="Скрыть баланс">{hidden?<EyeOff size={17}/>:<Eye size={17}/>}</button></div><strong>{hidden?'••••••':'0,00 USDT'}</strong><small>≈ 0,00 RUB</small></div>
    <div className="wallet-actions"><button className="primary"><ArrowDownToLine size={17}/> Пополнить</button><button className="secondary"><ArrowUpFromLine size={17}/> Вывести</button></div>
    <div className="wallet-stats"><div><span><Layers3 size={14}/> Доступно</span><b>0,00 USDT</b></div><div><span><span className="lock">♙</span> В ордерах</span><b>0,00 USDT</b></div></div>
    <div className="history-head"><h3>История операций</h3><button>Все <ChevronRight size={13}/></button></div>
    <div className="transactions">
      <div className="transaction"><div className="tx-icon green"><ArrowDownToLine size={17}/></div><div className="tx-copy"><b>Зачисление</b><small>12 дек, 14:20</small><em>Успешно</em></div><strong className="positive">+1 000,00 USDT</strong></div>
      <div className="transaction"><div className="tx-icon"><ArrowUpFromLine size={17}/></div><div className="tx-copy"><b>Вывод</b><small>10 дек, 19:14</small><em>Успешно</em></div><strong>−500,00 USDT</strong></div>
      <div className="transaction"><div className="tx-icon"><ArrowDownUp size={17}/></div><div className="tx-copy"><b>P2P сделка</b><small>09 дек, 16:37</small><em className="finished">Завершена</em></div><strong className="positive">+200,00 USDT</strong></div>
    </div><BottomNav active="wallet"/>
  </section>
}
function Notifications() {
  return <section className="screen notifications-screen"><Brand/><div className="screen-heading"><h1>Уведомления</h1><p>Важные события и обновления</p></div><div className="notification-list">{[{title:'Добро пожаловать в ZENVEX',body:'Ваш аккаунт готов к работе.',date:'Сегодня, 18:42',icon:Bell},{title:'Безопасность аккаунта',body:'Не сообщайте коды подтверждения третьим лицам.',date:'12 дек, 14:20',icon:ShieldCheck},{title:'Обновление платформы',body:'Мы продолжаем улучшать интерфейс ZENVEX.',date:'10 дек, 09:15',icon:Layers3}].map(({title,body,date,icon:Icon})=><article className="notification-item" key={title}><span className="notification-icon"><Icon size={18}/></span><div><b>{title}</b><p>{body}</p><small>{date}</small></div></article>)}</div><BottomNav active="notifications"/></section>
}
function Profile() {
  return <section className="screen profile-screen">
    <Brand/><div className="screen-heading"><h1>Профиль</h1></div>
    <div className="profile-card"><div className="profile-main"><div className="profile-avatar"><UserRound size={27}/></div><div className="profile-name"><b>Пользователь <Verified/></b><small>ID: 108472</small></div><ChevronRight size={17}/></div><div className="profile-stats"><div><b><Star size={13} fill="currentColor"/> 4,97</b><small>Рейтинг</small></div><div><b>126</b><small>Сделок</small></div><div><b>99,6%</b><small>Успешных</small></div></div></div>
    <div className="profile-menu">
      {[{icon:Layers3,label:'Мои объявления'},{icon:Clock3,label:'История сделок'},{icon:ShieldCheck,label:'Безопасность'},{icon:Bell,label:'Уведомления'},{icon:Headphones,label:'Поддержка'}].map(({icon:Icon,label})=><button key={label}><Icon size={17}/><span>{label}</span><ChevronRight size={16}/></button>)}
    </div><BottomNav active="profile"/>
  </section>
}
export default function App() {
  const [active,setActive]=useState<Screen>('p2p')
  return <main className="app-shell">
    <div className="desktop-intro"><span className="intro-mark">Z</span><span>ZENVEX</span><small>Визуальный макет интерфейса</small></div>
    <div className="screens-grid">
      <div className="device"><Status/><P2P/></div>
      <div className="device"><Status/><Order/></div>
      <div className="device"><Status/><WalletScreen/></div>
      <div className="device"><Status/><Profile/></div>
    </div>
    <div className="mobile-stage">
      {active==='p2p'&&<P2P/>}{active==='orders'&&<OrdersScreen/>}{active==='order'&&<Order/>}{active==='wallet'&&<WalletScreen/>}{active==='notifications'&&<Notifications/>}{active==='profile'&&<Profile/>}
      <BottomNav active={active} onChange={setActive}/>
    </div>
    <div className="footnote"><span> ZENVEX </span><i/> Интерфейс · Демонстрационный режим</div>
  </main>
}
