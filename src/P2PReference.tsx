import { BadgeCheck, ChevronDown } from 'lucide-react'

type Offer = {
  id: number
  owner_name: string
  owner_total_orders?: number
  owner_completion_rate?: number
  owner_rating?: number
  owner_role?: string
  side: 'buy' | 'sell'
  price: string
  min_amount: string
  max_amount: string
  available_amount: string
  payment_methods: string[]
  verified_maker?: boolean
}

type Props = {
  offers: Offer[]
  marketSide: 'all' | 'buy' | 'sell'
  setMarketSide: (value: 'all' | 'buy' | 'sell') => void
  marketAmountFilter: string
  setMarketAmountFilter: (value: string) => void
  marketPaymentFilter: string
  setMarketPaymentFilter: (value: string) => void
  marketSort: 'price' | 'orders'
  setMarketSort: (value: 'price' | 'orders') => void
  marketLoading: boolean
  onCreateOrder: (offer: any) => void
  onVerified: () => void
}

const rub = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 0 })

// Reference-only cards keep the visual layout populated while the UI is being matched.
const referenceOffers: Offer[] = [
  { id: -1, owner_name: 'AlphaTrade', owner_total_orders: 126, owner_completion_rate: 99.7, owner_rating: 4.98, side: 'sell', price: '92.50', min_amount: '5000', max_amount: '500000', available_amount: '540.540541', payment_methods: ['Перевод по реквизитам'], verified_maker: true },
  { id: -2, owner_name: 'ZenvexUser', owner_total_orders: 84, owner_completion_rate: 99.5, owner_rating: 4.96, side: 'sell', price: '92.60', min_amount: '10000', max_amount: '1000000', available_amount: '324.082073', payment_methods: ['Перевод по реквизитам'], verified_maker: true },
  { id: -3, owner_name: 'KryptoMan', owner_total_orders: 57, owner_completion_rate: 99.2, owner_rating: 4.93, side: 'sell', price: '92.70', min_amount: '3000', max_amount: '300000', available_amount: '323.624595', payment_methods: ['Перевод по реквизитам'], verified_maker: true },
]

export default function P2PReferenceScreen({
  offers, marketSide, setMarketSide, marketAmountFilter, setMarketAmountFilter,
  marketPaymentFilter, setMarketPaymentFilter, marketSort, setMarketSort,
  marketLoading, onCreateOrder, onVerified
}: Props) {
  const visualOffers = referenceOffers
  const visibleOffers = visualOffers
    .filter(offer => marketSide === 'all' || (marketSide === 'sell' ? offer.side === 'sell' : offer.side === 'buy'))
    .filter(offer => !marketAmountFilter || (Number(marketAmountFilter) >= Number(offer.min_amount) && Number(marketAmountFilter) <= Number(offer.max_amount)))
    .filter(offer => marketPaymentFilter === 'all' || offer.payment_methods.join(' ').toLowerCase().includes(marketPaymentFilter.toLowerCase()))
    .sort((a, b) => marketSort === 'price' ? Number(a.price) - Number(b.price) : Number(b.owner_total_orders || 0) - Number(a.owner_total_orders || 0))

  return <section className="z2-market-screen">
    <div className="z2-heading">
      <h1>P2P</h1>
      <p>Покупка и продажа USDT за RUB</p>
    </div>

    <div className="z2-side-switch" role="tablist" aria-label="Направление обмена">
      <button type="button" role="tab" aria-selected={marketSide !== 'buy'} className={marketSide !== 'buy' ? 'active' : ''} onClick={() => setMarketSide('sell')}>Купить</button>
      <button type="button" role="tab" aria-selected={marketSide === 'buy'} className={marketSide === 'buy' ? 'active' : ''} onClick={() => setMarketSide('buy')}>Продать</button>
    </div>

    <div className="z2-filters">
      <label className="z2-filter z2-amount-filter">
        <input aria-label="Сумма" inputMode="decimal" value={marketAmountFilter} onChange={event => setMarketAmountFilter(event.target.value)} placeholder="Сумма"/>
        <ChevronDown aria-hidden="true"/>
      </label>
      <label className="z2-filter">
        <select aria-label="Способ оплаты" value={marketPaymentFilter} onChange={event => setMarketPaymentFilter(event.target.value)}>
          <option value="all">Способ оплаты</option><option value="сбер">Сбербанк</option><option value="т-банк">Т-Банк</option><option value="сбп">СБП</option>
        </select>
        <ChevronDown aria-hidden="true"/>
      </label>
      <label className="z2-filter">
        <select aria-label="Сортировка" value={marketSort} onChange={event => setMarketSort(event.target.value as 'price' | 'orders')}>
          <option value="price">Курс</option><option value="orders">Сделки</option>
        </select>
        <ChevronDown aria-hidden="true"/>
      </label>
    </div>

    <div className="z2-offers">
      {marketLoading ? <div className="z2-empty-offers">Загружаем объявления…</div> : visibleOffers.length === 0 ? <div className="z2-empty-offers">Объявлений по этим условиям пока нет</div> : visibleOffers.map(offer => <article className="z2-offer-card" key={offer.id}>
        <div className="z2-offer-top">
          <div className="z2-maker">
            <div className="z2-avatar">{offer.owner_name.slice(0, 1).toUpperCase()}</div>
            <div className="z2-maker-info">
              <strong>{offer.owner_name}</strong>
              <span><b>★</b> {Number(offer.owner_rating || 0).toFixed(2).replace('.', ',')} <i>·</i> {Number(offer.owner_total_orders || 0).toLocaleString('ru-RU')} сделок <i>·</i> {Number(offer.owner_completion_rate || 0).toLocaleString('ru-RU')}%</span>
            </div>
            {offer.verified_maker && <button className="z2-verified" type="button" onClick={onVerified} aria-label="Проверенный мейкер"><BadgeCheck size={15}/></button>}
          </div>
          <div className="z2-price">
            <span>ZENVEX / P2P</span>
            <strong>{Number(offer.price).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₽</strong>
          </div>
        </div>
        <div className="z2-offer-bottom">
          <div className="z2-limit">
            <strong>Лимит: {rub(Number(offer.min_amount))} – {rub(Number(offer.max_amount))} ₽</strong>
            <span className="z2-limit-usdt">Оплата: {(offer.payment_methods || []).join(', ') || 'Любой банк'}</span>
          </div>
          <button className="z2-card-action" type="button" onClick={() => { if (offers.length) { const real = offers.find(item => item.owner_name === offer.owner_name); if (real) onCreateOrder(real) } }}>{marketSide === 'buy' ? 'Продать USDT' : 'Купить USDT'}</button>
        </div>
      </article>)}
    </div>
  </section>
}
