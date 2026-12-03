"use client";

export default function GlobalError({ reset }: { error: Error; reset: () => void }) {
  return (
    <div className="crashroom opening">
      <main id="room-main" style={{ paddingTop: 72, paddingBottom: 72, maxWidth: 640 }}>
        <section className="scene-card">
          <span className="eyebrow rewind-pill">放映室短暂中断</span>
          <h2>这一幕暂时没加载出来</h2>
          <p className="scene-prose">
            页面遇到意外错误，但你保存在本地浏览器的行动预案和未过期会话仍留在当前设备里。
          </p>
          <div style={{ marginTop: 24 }}>
            <button type="button" className="button button-primary" onClick={reset}>
              重新进入放映室
            </button>
          </div>
        </section>
      </main>
    </div>
  );
}
