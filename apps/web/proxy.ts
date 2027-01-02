import { NextResponse, type NextRequest } from 'next/server';
import { buildCsp, createNonce } from './lib/csp';

/** Для каждой страницы — новый nonce и строгая CSP (страницы рендерятся динамически). */
export function proxy(request: NextRequest) {
  // Битая %-последовательность в адресе: Next отвечает на неё 500, а это ошибка
  // клиента. Нулевой символ база не принимает нигде: ни в адресе, ни в поиске.
  try {
    const path = decodeURIComponent(request.nextUrl.pathname);
    if (path.includes('\0') || request.nextUrl.search.includes('%00')) throw new URIError();
  } catch {
    return new NextResponse(null, { status: 400 });
  }
  // API и файлы: здесь проверяется только адрес, CSP нужна страницам
  if (/^\/(?:api|media)\//.test(request.nextUrl.pathname)) return NextResponse.next();
  const nonce = createNonce();
  const csp = buildCsp(nonce, { dev: process.env.NODE_ENV === 'development' });
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  // страница, с которой отправляем на вход, чтобы потом вернуть обратно (server/page-path.ts)
  requestHeaders.set('x-page-path', request.nextUrl.pathname + request.nextUrl.search);
  requestHeaders.set('Content-Security-Policy', csp);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy', csp);
  return response;
}

export const config = {
  // И для заранее загруженных страниц (prefetch): браузер может показать именно их.
  matcher: [
    // pdfjs/ — файлы программы чтения PDF: её обработчику нужна своя, без CSP страницы, среда
    '/((?!api/|_next/static/|_next/image|site/|pdfjs/|media/|sw\\.js$|manifest\\.webmanifest$).*)',
    // только адреса с «%»: остальные запросы к API (и загрузка файлов) идут мимо
    '/(api|media)/(.*%.*)',
  ],
};
