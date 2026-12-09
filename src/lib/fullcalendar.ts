// Emit actual files (including the small palette) and load them only when the
// calendar is needed. Static CSS imports are eagerly hoisted by Astro.
import skeletonUrl from 'fullcalendar/skeleton.css?url&no-inline';
import themeUrl from 'fullcalendar/themes/classic/theme.css?url&no-inline';
import paletteUrl from 'fullcalendar/themes/classic/palette.css?url&no-inline';

export { Calendar } from 'fullcalendar';
export { default as dayGridPlugin } from 'fullcalendar/daygrid';
export { default as locale } from 'fullcalendar/locales/ja';
export { default as themePlugin } from 'fullcalendar/themes/classic';

export async function loadCalendarStyles(): Promise<void> {
  await Promise.all([skeletonUrl, themeUrl, paletteUrl].map(href => new Promise<void>((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.onload = () => resolve();
    link.onerror = () => {
      link.remove();
      reject(new Error('Calendar stylesheet failed to load'));
    };
    document.head.append(link);
  })));
}
