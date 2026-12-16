// Only Vite dev and preview advertise local bridges on the HTML response.
export interface BridgeAvailability {
  iphone: boolean;
  obs: boolean;
}

function advertised(names: string[]): BridgeAvailability {
  return { iphone: names.includes('langcore-iphone'), obs: names.includes('langcore-obs') };
}

// Older webviews lack navigation timing. Only a timeout merits a retry.
async function checkDocument(timeoutMs: number): Promise<BridgeAvailability | null> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await Promise.race([
      fetch('./index.html', {
        method: 'HEAD',
        headers: { Accept: 'text/html' },
        cache: 'no-store',
        signal: controller.signal,
      }),
      new Promise<null>(resolve => {
        timer = setTimeout(() => {
          resolve(null);
          controller.abort();
        }, timeoutMs);
      }),
    ]);
    if (!response) return null;
    const header = response.ok && response.headers.get('Server-Timing');
    return advertised(header ? header.split(',').map(name => name.trim()) : []);
  } catch {
    return advertised([]);
  } finally {
    clearTimeout(timer);
  }
}

// Cache both attempts for the lifetime of this document, including React remounts.
let initial: ReturnType<typeof checkDocument> | undefined;
let retry: ReturnType<typeof checkDocument> | undefined;

export function discoverBridges(report: (bridges: BridgeAvailability) => void) {
  const navigation = window.performance?.getEntriesByType?.('navigation')[0] as
    | PerformanceNavigationTiming
    | undefined;
  if (navigation?.serverTiming) {
    report(advertised(navigation.serverTiming.map(metric => metric.name)));
    return;
  }

  let cancelled = false;
  void (initial ??= checkDocument(1000)).then(async result => {
    if (cancelled) return;
    // Release OBS startup after one second, then retry once in the background.
    report(result ?? advertised([]));
    if (result) return;
    const recovered = await (retry ??= checkDocument(3000));
    if (!cancelled && recovered && (recovered.iphone || recovered.obs)) report(recovered);
  });
  return () => { cancelled = true; };
}
