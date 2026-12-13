export async function getWebGpuAdapter(browser: { userAgent: string; gpu?: Pick<GPU, 'requestAdapter'> }) {
  // Safari exposes WebGPU even on systems where inference trips WebKit's GPU watchdog.
  const safari = browser.userAgent.includes('AppleWebKit/')
    && /\bVersion\/[\d.]+ (?:Mobile\/\S+ )?Safari\//.test(browser.userAgent);
  if (safari) return null;

  try {
    return await browser.gpu?.requestAdapter() ?? null;
  } catch (error) {
    console.warn('Could not detect a WebGPU adapter.', error);
    return null;
  }
}
