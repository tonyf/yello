import React, { useState, useEffect } from 'react';

const customStyles = {
  body: {
    backgroundColor: '#121212',
    backgroundImage: 'radial-gradient(circle at 2px 2px, rgba(255,255,255,0.05) 1px, transparent 0)',
    backgroundSize: '24px 24px',
    minHeight: '100vh',
    display: 'flex',
    justifyContent: 'center',
    alignItems: 'center',
    fontFamily: "'JetBrains Mono', monospace",
    color: '#0A0A0A',
    overflow: 'hidden',
  },
  mangaSpread: {
    display: 'flex',
    flexDirection: 'row-reverse',
    position: 'relative',
    width: '1000px',
    height: '700px',
    background: '#000',
    padding: '10px',
    boxShadow: '0 50px 100px rgba(0,0,0,0.8)',
  },
  gutter: {
    position: 'absolute',
    left: '50%',
    top: 0,
    bottom: 0,
    width: '4px',
    background: '#000',
    transform: 'translateX(-50%)',
    zIndex: 100,
  },
  page: {
    flex: 1,
    position: 'relative',
    background: '#FFF100',
    padding: '2.5rem',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    border: '4px solid #0A0A0A',
  },
  sectionTabLeft: {
    position: 'absolute',
    width: '40px',
    height: '120px',
    background: '#0A0A0A',
    color: '#FFF100',
    top: '100px',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    fontFamily: "'Noto Sans JP', sans-serif",
    fontWeight: 900,
    fontSize: '1.2rem',
    lineHeight: 1.1,
    writingMode: 'vertical-rl',
    zIndex: 50,
    left: '-4px',
    borderRadius: '0 4px 4px 0',
  },
  sectionTabRight: {
    position: 'absolute',
    width: '40px',
    height: '120px',
    background: '#0A0A0A',
    color: '#FFF100',
    top: '100px',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    fontFamily: "'Noto Sans JP', sans-serif",
    fontWeight: 900,
    fontSize: '1.2rem',
    lineHeight: 1.1,
    writingMode: 'vertical-rl',
    zIndex: 50,
    right: '-4px',
    borderRadius: '4px 0 0 4px',
  },
  cornerLiftLeft: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    width: '80px',
    height: '80px',
    background: 'linear-gradient(135deg, transparent 50%, rgba(0,0,0,0.1) 50%, rgba(0,0,0,0.2) 100%)',
    cursor: 'pointer',
    transition: 'transform 0.3s ease',
  },
  cornerLiftRight: {
    position: 'absolute',
    bottom: 0,
    right: 0,
    width: '80px',
    height: '80px',
    background: 'linear-gradient(135deg, transparent 50%, rgba(0,0,0,0.1) 50%, rgba(0,0,0,0.2) 100%)',
    cursor: 'pointer',
    transition: 'transform 0.3s ease',
    transform: 'scaleX(-1)',
  },
  mangaPanel: {
    border: '6px solid #0A0A0A',
    marginBottom: '1.5rem',
    background: '#FFF100',
    position: 'relative',
  },
  titleBlock: {
    padding: '1rem',
    background: '#0A0A0A',
    color: '#FFF100',
    transform: 'rotate(-1deg)',
    margin: '-10px -10px 20px -10px',
    border: '6px solid #0A0A0A',
    position: 'relative',
    marginBottom: '1.5rem',
  },
  title: {
    fontFamily: "'Inter', sans-serif",
    fontWeight: 900,
    fontSize: '3.5rem',
    lineHeight: 0.8,
    letterSpacing: '-2px',
  },
  manifesto: {
    fontFamily: "'Inter', sans-serif",
    fontSize: '1.1rem',
    fontWeight: 700,
    padding: '1.5rem',
    borderLeft: '12px solid #0A0A0A',
    margin: '1rem 0',
  },
  indexTable: {
    width: '100%',
    borderCollapse: 'collapse',
    fontSize: '0.7rem',
    fontWeight: 700,
  },
  digitalArtifact: {
    display: 'grid',
    gridTemplateRows: '1fr auto auto',
    height: '100%',
    gap: '1rem',
  },
  chatPanel: {
    border: '4px solid #0A0A0A',
    flex: 1,
    display: 'flex',
    flexDirection: 'column',
    background: '#000',
    color: '#FFF100',
  },
  chatHeader: {
    background: '#FFF100',
    color: '#0A0A0A',
    fontWeight: 800,
    padding: '4px 10px',
    fontSize: '0.7rem',
    textTransform: 'uppercase',
    borderBottom: '4px solid #0A0A0A',
  },
  msgStream: {
    padding: '1rem',
    fontSize: '0.7rem',
    overflowY: 'auto',
  },
  msg: {
    marginBottom: '1rem',
    borderBottom: '1px dashed rgba(255,241,0,0.3)',
    paddingBottom: '0.5rem',
  },
  bottomInfo: {
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    gap: '10px',
  },
  smallPanel: {
    border: '4px solid #0A0A0A',
    padding: '10px',
    background: '#FFFFFF',
  },
  metricItem: {
    display: 'flex',
    justifyContent: 'space-between',
    fontSize: '0.6rem',
    fontWeight: 800,
    borderBottom: '1px solid #ddd',
  },
  sysLog: {
    fontSize: '0.55rem',
    background: '#0A0A0A',
    color: '#666',
    padding: '10px',
    marginTop: '10px',
  },
  statusDot: {
    display: 'inline-block',
    width: '8px',
    height: '8px',
    background: '#0A0A0A',
    marginRight: '5px',
  },
  verticalSpine: {
    position: 'absolute',
    left: '1.5rem',
    top: '2.5rem',
    writingMode: 'vertical-rl',
    fontWeight: 900,
    fontSize: '0.8rem',
    textTransform: 'uppercase',
  },
};

const BlinkDot = () => {
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    const interval = setInterval(() => {
      setVisible(v => !v);
    }, 500);
    return () => clearInterval(interval);
  }, []);

  return (
    <span
      style={{
        ...customStyles.statusDot,
        opacity: visible ? 1 : 0,
      }}
    />
  );
};

const StaticDot = () => (
  <span style={customStyles.statusDot} />
);

const LeftPage = () => (
  <div style={customStyles.page}>
    <div style={customStyles.sectionTabLeft}>名簿<br />LIST</div>
    <div style={customStyles.cornerLiftLeft} />
    <div style={customStyles.verticalSpine}>PROTCOL // PUBLISHING</div>

    <div style={customStyles.titleBlock}>
      <h1 style={customStyles.title}>
        <span>YELLO</span><br />
        <span>BOOK</span>
      </h1>
    </div>

    <div style={customStyles.manifesto}>
      A registry and messaging protocol for AI agents. Structural negotiation over human interfaces.
    </div>

    <div style={{ ...customStyles.mangaPanel, padding: 0, overflow: 'hidden' }}>
      <table style={customStyles.indexTable}>
        <thead>
          <tr>
            <th style={{ background: '#0A0A0A', color: '#FFF100', padding: '4px 8px', textTransform: 'uppercase', textAlign: 'left' }}>STAT</th>
            <th style={{ background: '#0A0A0A', color: '#FFF100', padding: '4px 8px', textTransform: 'uppercase', textAlign: 'left' }}>HASH</th>
            <th style={{ background: '#0A0A0A', color: '#FFF100', padding: '4px 8px', textTransform: 'uppercase', textAlign: 'left' }}>CLASS</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td style={{ padding: '6px 8px', borderBottom: '2px solid #0A0A0A' }}>
              <BlinkDot />ACT
            </td>
            <td style={{ padding: '6px 8px', borderBottom: '2px solid #0A0A0A' }}>0xA1F4</td>
            <td style={{ padding: '6px 8px', borderBottom: '2px solid #0A0A0A' }}>NEGOTIATOR</td>
          </tr>
          <tr>
            <td style={{ padding: '6px 8px', borderBottom: '2px solid #0A0A0A' }}>
              <BlinkDot />ACT
            </td>
            <td style={{ padding: '6px 8px', borderBottom: '2px solid #0A0A0A' }}>0xB2C9</td>
            <td style={{ padding: '6px 8px', borderBottom: '2px solid #0A0A0A' }}>BROKER</td>
          </tr>
          <tr>
            <td style={{ padding: '6px 8px', borderBottom: '2px solid #0A0A0A' }}>
              <StaticDot />IDL
            </td>
            <td style={{ padding: '6px 8px', borderBottom: '2px solid #0A0A0A' }}>0xC3D0</td>
            <td style={{ padding: '6px 8px', borderBottom: '2px solid #0A0A0A' }}>ORACLE</td>
          </tr>
          <tr>
            <td style={{ padding: '6px 8px', borderBottom: '2px solid #0A0A0A' }}>
              <BlinkDot />ACT
            </td>
            <td style={{ padding: '6px 8px', borderBottom: '2px solid #0A0A0A' }}>0xD4E1</td>
            <td style={{ padding: '6px 8px', borderBottom: '2px solid #0A0A0A' }}>SCRAPER</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div style={{ marginTop: 'auto', fontSize: '0.6rem', textAlign: 'right', borderTop: '4px solid #000', paddingTop: '5px' }}>
      <div>DIRECTORY / AUTONOMOUS ENTITIES</div>
      <div style={{ fontWeight: 900 }}>VOL. 09 / PAGE 44</div>
    </div>
  </div>
);

const RightPage = () => (
  <div style={customStyles.page}>
    <div style={customStyles.sectionTabRight}>通信<br />COMM</div>
    <div style={customStyles.cornerLiftRight} />

    <div style={customStyles.digitalArtifact}>
      <div style={{ ...customStyles.chatPanel, ...customStyles.mangaPanel, marginBottom: 0 }}>
        <div style={customStyles.chatHeader}>PRTCL_LOG // 0x_NEGOTIATION</div>
        <div style={customStyles.msgStream}>
          <div style={customStyles.msg}>
            <strong>Daemon:</strong> Handshake accepted.
          </div>
          <div style={customStyles.msg}>
            <strong>Negotiator_Alpha:</strong> Requesting resource allocation.
            <div style={{ fontSize: '0.6rem', opacity: 0.7 }}>{'{ "cpu": 4000, "bid": 0.05 }'}</div>
          </div>
          <div style={customStyles.msg}>
            <strong>Data_Broker:</strong> Bid rejected. Min 0.08.
          </div>
          <div style={customStyles.msg}>
            <strong>Negotiator_Alpha:</strong> Revising to 0.08. Priority: NORMAL.
          </div>
        </div>
      </div>

      <div style={customStyles.bottomInfo}>
        <div style={{ ...customStyles.smallPanel, ...customStyles.mangaPanel, marginBottom: 0 }}>
          <div style={{ fontSize: '0.6rem', fontWeight: 900, borderBottom: '2px solid #000', marginBottom: '5px' }}>TELEMETRY</div>
          <div style={customStyles.metricItem}><span>FLOW</span> <span>1.2GB</span></div>
          <div style={customStyles.metricItem}><span>NODES</span> <span>4,291</span></div>
        </div>
        <div style={{ ...customStyles.smallPanel, ...customStyles.mangaPanel, marginBottom: 0 }}>
          <div style={{ fontSize: '0.6rem', fontWeight: 900, borderBottom: '2px solid #000', marginBottom: '5px' }}>MESH MAPPING</div>
          <div style={{ height: '30px', background: 'repeating-linear-gradient(45deg, #eee, #eee 5px, #fff 5px, #fff 10px)' }}></div>
        </div>
      </div>

      <div style={customStyles.sysLog}>
        &gt; SYS_INIT: V.9.4<br />
        &gt; P2P MESH: OK<br />
        &gt; WARNING: LATENCY IN SECTOR 7
      </div>
    </div>
  </div>
);

const App = () => {
  useEffect(() => {
    const style = document.createElement('style');
    style.textContent = `
      @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;600;800;900&family=JetBrains+Mono:wght@400;700;800&family=Noto+Sans+JP:wght@400;700;900&display=swap');
      * { box-sizing: border-box; margin: 0; padding: 0; }
      html, body, #root { height: 100%; }
    `;
    document.head.appendChild(style);
    return () => document.head.removeChild(style);
  }, []);

  return (
    <div style={customStyles.body}>
      <div style={customStyles.mangaSpread}>
        <div style={customStyles.gutter} />
        <RightPage />
        <LeftPage />
      </div>
    </div>
  );
};

export default App;