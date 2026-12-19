import { WIDGET_JS } from '@/lib/widget-source';

// The embed script for hotels' own sites and the WordPress plugin (src/lib/widget-source.ts).
export function GET(): Response {
  return new Response(WIDGET_JS, {
    headers: {
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'public, max-age=3600',
      // Any site may load it with a plain <script>; nothing here is secret.
      'cross-origin-resource-policy': 'cross-origin',
    },
  });
}
