/**
 * Launch options for Playwright's Chromium. Headless, it draws WebGL in software (SwiftShader)
 * unless asked for the GPU, which blocks a CAD view's page for seconds, longer than a click waits
 * (research/05-sandboxing.md, Pitfalls). `--enable-gpu` takes the platform's own backend; where
 * there is no GPU, SwiftShader still draws, by the --enable-unsafe-swiftshader Playwright passes.
 */
export function chromiumLaunchOptions(): { args: string[] } {
  return { args: ["--enable-gpu"] };
}
