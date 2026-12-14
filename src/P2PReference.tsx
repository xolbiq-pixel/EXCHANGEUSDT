import { BadgeCheck, ChevronDown } from 'lucide-react'
import './zenvex-rebuild.css'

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

// Visual fallback only. It is never submitted as a real offer or used to create an order.
const previewOffers: Offer[] = [
  { id: -1, owner_name: 'AlphaTrade', owner_total_orders: 126, owner_completion_rate: 99.7, owner_rating: 4.98, side: 'sell', price: '92.50', min_amount: '108.108108', max_amount: '540.540541', available_amount: '540.540541', payment_methods: ['Перевод по реквизитам'], verified_maker: true },
  { id: -2, owner_name: 'ZenvexUser', owner_total_orders: 84, owner_completion_rate: 99.2, owner_rating: 4.96, side: 'sell', price: '92.60', min_amount: '108.099352', max_amount: '324.082073', available_amount: '324.082073', payment_methods: ['Перевод по реквизитам'], verified_maker: true },
  { id: -3, owner_name: 'CryptoMan', owner_total_orders: 57, owner_completion_rate: 98.9, owner_rating: 4.93, side: 'sell', price: '92.70', min_amount: '32.36246', max_amount: '323.624595', available_amount: '323.624595', payment_methods: ['Перевод по реквизитам'], verified_maker: true },
]

export default function P2PReferenceScreen({
  offers, marketSide, setMarketSide, marketAmountFilter, setMarketAmountFilter,
  marketPaymentFilter, setMarketPaymentFilter, marketSort, setMarketSort,
  marketLoading, onCreateOrder, onVerified
}: Props) {
  const hasLiveOffers = offers.length > 0
  const sourceOffers = hasLiveOffers ? offers : previewOffers
  const visibleOffers = sourceOffers
    .filter(offer => !hasLiveOffers || marketSide === 'all' || (marketSide === 'sell' ? offer.side === 'sell' : offer.side === 'buy'))
    .map(offer => hasLiveOffers ? offer : ({ ...offer, side: marketSide === 'buy' ? 'buy' as const : 'sell' as const }))

  return <section className="z2-market-screen">
    <div className="z2-heading">
      <h1>P2P</h1>
      <p>ПОКУПКА И ПРОДАЖА USDT ЗА RUB</p>
      <span className="z2-heading-rule" />
    </div>

    <div className="z2-side-switch" role="tablist" aria-label="Направление обмена">
      <button type="button" role="tab" aria-selected={marketSide === 'sell'} className={marketSide === 'sell' ? 'active' : ''} onClick={() => setMarketSide('sell')}>Купить USDT</button>
      <button type="button" role="tab" aria-selected={marketSide === 'buy'} className={marketSide === 'buy' ? 'active' : ''} onClick={() => setMarketSide('buy')}>Продать USDT</button>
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
          <option value="price">Лучший курс</option><option value="orders">По сделкам</option>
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
              <span><b>★</b> {Number(offer.owner_rating || 0).toFixed(2).replace('.', ',')} <i>·</i> {Number(offer.owner_total_orders || 0).toLocaleString('ru-RU')} сделок <i>·</i> {Number(offer.owner_completion_rate || 0).toLocaleString('ru-RU')}% выполнено</span>
            </div>
            {offer.verified_maker && <button className="z2-verified" type="button" onClick={onVerified} aria-label="Проверенный мейкер"><BadgeCheck size={25}/></button>}
          </div>
          <div className="z2-price">
            <span>ZENVEX / P2P</span>
            <strong>{Number(offer.price).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₽</strong>
          </div>
        </div>

        <div className="z2-limit">
          <strong>Лимит: {rub(Number(offer.min_amount) * Number(offer.price))} – {rub(Number(offer.max_amount) * Number(offer.price))} ₽</strong><span className="z2-limit-usdt">≈ {Number(offer.min_amount).toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2})} – {Number(offer.max_amount).toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2})} USDT</span>
          
        </div>

        <div className="z2-card-footer">
          <span>Оплата: {(offer.payment_methods || []).join(', ') || 'Способ оплаты не указан'}</span>
          <button type="button" disabled={!hasLiveOffers} onClick={() => hasLiveOffers && onCreateOrder(offer)}>{offer.side === 'sell' ? 'Купить USDT' : 'Продать USDT'}</button>
        </div>
      </article>)}
    </div>
  </section>
}
