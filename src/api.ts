export type ApiUser = { id:string; uid?:number; first_name:string; username?:string|null; role:string; [key:string]:unknown }
declare global { interface ImportMeta { readonly env: { readonly VITE_API_URL?: string } } interface Window { Telegram?: { WebApp?: { initData?:string; ready?:()=>void; expand?:()=>void; colorScheme?:string } } } }
const API_BASE = String(import.meta.env.VITE_API_URL || '')
let initData = ''
let currentUser: ApiUser | null = null
export function telegramInitData(){ return window.Telegram?.WebApp?.initData || '' }
export async function authenticate(){
  window.Telegram?.WebApp?.ready?.()
  window.Telegram?.WebApp?.expand?.()
  initData = telegramInitData()
  if(!initData) throw new Error('Откройте ZENVEX через Telegram, чтобы войти в аккаунт.')
  const response = await fetch(API_BASE + '/api/auth',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({initData})})
  const data = await response.json()
  if(!response.ok || !data.ok) throw new Error(data.message || 'Не удалось авторизоваться через Telegram.')
  currentUser = data.user
  return currentUser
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
