export type ApiUser = { id:string; uid?:number; first_name:string; username?:string|null; role:string; [key:string]:unknown }
declare global { interface ImportMeta { readonly env: { readonly VITE_API_URL?: string } } interface Window { Telegram?: { WebApp?: { initData?:string; ready?:()=>void; expand?:()=>void; colorScheme?:string } } } }
const API_BASE = String(import.meta.env.VITE_API_URL || 'https://ex24-telegram-api.onrender.com')
let initData = ''
let currentUser: ApiUser | null = null
export function telegramInitData(){ return window.Telegram?.WebApp?.initData || '' }
export async function authenticate(){
  window.Telegram?.WebApp?.ready?.()
  window.Telegram?.WebApp?.expand?.()
  initData = telegramInitData()
  if(!initData) throw new Error('Telegram не передал данные сессии. Закройте мини-приложение и откройте его кнопкой ZENVEX в боте.')
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), 45000)
  try {
    const response = await fetch(API_BASE + '/api/auth',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({initData}),signal:controller.signal,cache:'no-store'})
    const data = await response.json().catch(()=>({ok:false,code:'INVALID_SERVER_RESPONSE'}))
    if(!response.ok || !data.ok) {
      const messages:Record<string,string> = {
        INVALID_SIGNATURE:'Telegram не подтвердил подпись сессии. Закройте и заново откройте приложение из бота.',
        SESSION_EXPIRED:'Сессия Telegram устарела. Закройте и заново откройте приложение.',
        SUBSCRIPTION_REQUIRED:'Чтобы пользоваться ZENVEX, необходимо подписаться на официальный канал @kapriz_p2p.',
        DATABASE_NOT_CONFIGURED:'Сервер временно не подключён к базе данных.',
        ORIGIN_NOT_ALLOWED:'Домен приложения не разрешён сервером.'
      }
      throw new Error(messages[data.code] || data.message || 'Сервер отклонил вход ('+(data.code||response.status)+').')
    }
    currentUser = data.user
    return currentUser
  } catch(error:any) {
    if(error?.name==='AbortError') throw new Error('Сервер не ответил за 45 секунд. Нажмите «Повторить вход» ещё раз.')
    if(error instanceof TypeError) throw new Error('Не удалось связаться с сервером ZENVEX. Проверьте подключение и повторите вход.')
    throw error
  } finally {
    window.clearTimeout(timeout)
  }
}
export function getCurrentUser(){ return currentUser }
export async function api<T=any>(path:string, options:RequestInit={}) : Promise<T> {
  if(!initData) throw new Error('Нет Telegram-сессии. Откройте приложение из Telegram.')
  const headers = new Headers(options.headers || {})
  headers.set('content-type','application/json')
  headers.set('x-telegram-init-data',initData)
  const response = await fetch(API_BASE + path,{...options,headers})
  const data = await response.json().catch(()=>({ok:false,message:'Сервер вернул некорректный ответ'}))
  if(!response.ok || data?.ok===false) throw new Error(data.message || data.code || 'Ошибка запроса')
  return data as T
}
export function apiPost<T=any>(path:string, body:unknown){ return api<T>(path,{method:'POST',body:JSON.stringify(body)}) }
export function apiPut<T=any>(path:string, body:unknown){ return api<T>(path,{method:'PUT',body:JSON.stringify(body)}) }
