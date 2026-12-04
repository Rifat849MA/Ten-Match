// Mengalihkan impor CDN Firebase ke SDK tiruan agar app.js dapat dijalankan di Node.
export async function resolve(specifier, context, next) {
  if (specifier.startsWith("https://www.gstatic.com/firebasejs/")) {
    const name = specifier.split("/").pop();
    return { url: new URL(`./fake-${name}`, import.meta.url).href, shortCircuit: true };
  }
  return next(specifier, context);
}
