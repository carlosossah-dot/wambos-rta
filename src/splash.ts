/** Momento, en ms, en que empieza a desvanecerse (ver #splash en style.css). */
const FADE_OUT_AT = 2000

/** Logo de bienvenida. La animación es CSS; aquí solo se adelanta su final y se retira. */
export function setupSplash(splash: HTMLElement): void {
  const animation = splash.getAnimations()[0]
  if (!animation) return splash.remove() // ya se vio en esta sesión
  const skip = () => {
    if (Number(animation.currentTime) < FADE_OUT_AT) animation.currentTime = FADE_OUT_AT
  }
  splash.addEventListener('pointerdown', skip)
  window.addEventListener('keydown', skip)
  void animation.finished.then(() => {
    window.removeEventListener('keydown', skip)
    splash.remove()
  })
}
