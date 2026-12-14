import { useState } from 'react'
import { BadgeCheck, Bell, Check, ChevronRight, ChevronDown, Clock3, Copy, CreditCard, Eye, Headphones, Layers, LockKeyhole, ArrowDownToLine, ArrowUpFromLine, ArrowLeftRight, ShieldCheck, Wallet, Home, UserRound } from 'lucide-react'

const offers = [
 {name:'AlphaTrade',letter:'A',rating:'4,98',orders:'99,7%',price:'92,50',limit:'5 000 – 500 000 ₽',payment:'Перевод по реквизитам'},
 {name:'ZenvexUser',letter:'Z',rating:'4,96',orders:'99,5%',price:'92,60',limit:'10 000 – 1 000 000 ₽',payment:'Перевод по реквизитам'},
 {name:'KryptoMan',letter:'K',rating:'4,93',orders:'99,2%',price:'92,70',limit:'3 000 – 300 000 ₽',payment:'Перевод по реквизитам'},
]

export function ReferenceMarket(){
 const [side,setSide]=useState<'buy'|'sell'>('buy')
 const [amount,setAmount]=useState('Сумма')
 const [payment,setPayment]=useState('Способ оплаты')
 const [sort,setSort]=useState('Курс')
 return <section className="ref-screen ref-market">
  <div className="ref-heading"><h1>P2P</h1><p>Покупка и продажа USDT за RUB</p></div>
  <div className="ref-tabs" role="tablist"><button className={side==='buy'?'active':''} onClick={()=>setSide('buy')}>Купить USDT</button><button className={side==='sell'?'active':''} onClick={()=>setSide('sell')}>Продать USDT</button></div>
  <div className="ref-filters">
   <button onClick={()=>setAmount(amount==='Сумма'?'Любая сумма':'Сумма')}>{amount}<ChevronDown/></button>
   <button onClick={()=>setPayment(payment==='Способ оплаты'?'Любой банк':'Способ оплаты')}>{payment}<ChevronDown/></button>
   <button onClick={()=>setSort(sort==='Курс'?'Сделки':'Курс')}>{sort}<ChevronDown/></button>
  </div>
  <div className="ref-offers">{offers.map(o=><article className="ref-offer" key={o.name}>
   <div className="ref-offer-main">
    <div className="ref-avatar">{o.letter}</div>
    <div className="ref-seller"><b>{o.name}<BadgeCheck/></b><span><i>★</i> {o.rating}<em>·</em>{o.orders} сделок</span></div>
    <strong className="ref-price">{o.price} ₽</strong>
   </div>
   <div className="ref-offer-limit"><b>Лимит: {o.limit}</b></div>
   <div className="ref-offer-footer"><span>Оплата: {o.payment}</span><button>{side==='buy'?'Купить USDT':'Продать USDT'}</button></div>
  </article>)}</div>
 </section>
}

export function ReferenceOrder(){return <section className="ref-screen ref-order">
 <div className="ref-order-head"><button aria-label="Назад"><ChevronRight/></button><b>ZENVEX</b><button aria-label="Поделиться"><Copy/></button></div>
 <h2>Ордер #842736</h2>
 <div className="ref-order-status"><div><CreditCard/><span><b>Ожидает оплаты</b><small>Оплатите ордер в течение</small></span></div><strong>14:58</strong><div className="ref-progress"><i/></div></div>
 <div className="ref-order-data"><div><span>Сумма к оплате</span><b>92 500,00 ₽</b></div><div><span>Вы получите</span><b>1 000,00 USDT</b></div><div><span>Курс</span><b>92,50 ₽</b></div></div>
 <div className="ref-counterparty"><div className="ref-avatar">A</div><div><b>AlphaTrade <BadgeCheck/></b><small>★ 4,98&nbsp; · &nbsp;99,7% сделок</small></div><ChevronRight/></div>
 <h3 className="ref-section-title">Реквизиты для оплаты</h3>
 <div className="ref-order-data ref-requisites"><div><span>▣ Карта •••• 4821</span><Copy/></div><div><span>Получатель: Иван А. С.</span><Copy/></div></div>
 <button className="ref-primary">Я оплатил</button><button className="ref-secondary">Открыть чат</button>
 <h3 className="ref-section-title">Хронология сделки</h3>
 <div className="ref-timeline"><div className="done"><i/><span><b>Ордер создан</b><small>Сегодня, 18:42</small></span></div><div><i/><span>Ожидает вашей оплаты</span></div><div><i/><span>Подтверждение получения USDT</span></div></div>
 </section>}

export function ReferenceWallet(){return <section className="ref-screen ref-wallet">
 <div className="ref-heading"><h1>Кошелёк</h1><p>Ваш баланс и операции</p></div>
 <div className="ref-balance"><div><span><Layers/> Баланс USDT</span><Eye/></div><strong>0,00 USDT</strong><small>≈ 0,00 RUB</small></div>
 <div className="ref-wallet-actions"><button className="ref-primary"><ArrowDownToLine/>Пополнить</button><button className="ref-secondary"><ArrowUpFromLine/>Вывести</button></div>
 <div className="ref-wallet-breakdown"><div><span><Layers/>Доступно</span><b>0,00 USDT</b></div><div><span><LockKeyhole/>В ордерах</span><b>0,00 USDT</b></div></div>
 <div className="ref-history-head"><b>История операций</b><span>Все <ChevronRight/></span></div>
 <div className="ref-transactions"><div><i className="green">↓</i><span><b>Зачисление</b><small>12 дек, 14:20</small></span><strong>+1 000,00 USDT<small>Успешно</small></strong></div><div><i>↑</i><span><b>Вывод</b><small>10 дек, 19:14</small></span><strong>−500,00 USDT<small>Успешно</small></strong></div><div><i>⇄</i><span><b>P2P сделка</b><small>09 дек, 16:37</small></span><strong>+200,00 USDT<small>Завершена</small></strong></div></div>
 </section>}

export function ReferenceProfile(){return <section className="ref-screen ref-profile">
 <div className="ref-heading"><h1>Профиль</h1></div>
 <div className="ref-profile-card"><div className="ref-profile-user"><div className="ref-profile-photo"><UserRound/></div><div><b>Пользователь <BadgeCheck/></b><small>ID: 108472</small></div><ChevronRight/></div><div className="ref-stats"><div><b>★ 4,97</b><small>Рейтинг</small></div><div><b>126</b><small>Сделок</small></div><div><b>99,6%</b><small>Успешных</small></div></div></div>
 <div className="ref-menu">{[[Layers,'Мои объявления'],[Clock3,'История сделок'],[ShieldCheck,'Безопасность'],[Bell,'Уведомления'],[Headphones,'Поддержка']].map(([Icon,label]:any)=><div key={label}><Icon/><b>{label}</b><ChevronRight/></div>)}</div>
 </section>}

export function ReferenceNotifications(){return <section className="ref-screen ref-profile"><div className="ref-heading"><h1>Уведомления</h1><p>Последние события</p></div><div className="ref-menu"><div><Bell/><b>Новых уведомлений пока нет</b></div></div></section>}

export function ReferencePreview(){
 const [tab,setTab]=useState('P2P')
 const tabs=[['P2P',Home],['Кошелёк',Wallet],['История',Clock3],['Уведомления',Bell],['Профиль',UserRound]] as const
 return <main className="ref-preview-shell">
  <header className="ref-preview-header"><span>ZENVEX</span><span className="ref-preview-bell"><Bell/></span></header>
  {tab==='P2P'?<ReferenceMarket/>:tab==='Кошелёк'?<ReferenceWallet/>:tab==='История'?<ReferenceOrder/>:tab==='Профиль'?<ReferenceProfile/>:<ReferenceNotifications/>}
  <nav className="ref-preview-nav">{tabs.map(([name,Icon])=><button key={name} className={tab===name?'active':''} onClick={()=>setTab(name)}><Icon/><small>{name}</small></button>)}</nav>
 </main>
}
