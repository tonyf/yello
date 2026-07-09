import React, { useState, useEffect, useRef } from 'react';
import { BrowserRouter as Router, Routes, Route, Link } from 'react-router-dom';

const customStyles = {
  root: {
    '--yellow': '#FFFF00',
    '--black': '#000000',
    '--white': '#FFFFFF',
  },
  body: {
    backgroundColor: '#FFFF00',
    color: '#000000',
    fontFamily: "'Inter', sans-serif",
    overflowX: 'hidden',
    fontSize: '14px',
    WebkitFontSmoothing: 'antialiased',
  },
  cursor: {
    cursor: 'crosshair',
  },
  mono: {
    fontFamily: "'JetBrains Mono', monospace",
    fontSize: '11px',
    letterSpacing: '0.05em',
    textTransform: 'uppercase',
  },
  nav: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: '24px 40px',
    borderBottom: '2px solid #000000',
    position: 'sticky',
    top: 0,
    background: '#FFFF00',
    zIndex: 1000,
    cursor: 'crosshair',
  },
  logo: {
    fontWeight: 900,
    fontSize: '24px',
    letterSpacing: '-1px',
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    cursor: 'crosshair',
  },
  logoMark: {
    width: '32px',
    height: '18px',
    background: '#000000',
    borderRadius: '20px',
  },
  navLinks: {
    display: 'flex',
    gap: '40px',
  },
  navLink: {
    textDecoration: 'none',
    color: '#000000',
    fontWeight: 700,
    textTransform: 'uppercase',
    fontSize: '12px',
    cursor: 'crosshair',
  },
  hero: {
    padding: '80px 40px',
    borderBottom: '2px solid #000000',
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    gap: '40px',
  },
  heroTitle: {
    cursor: 'crosshair',
  },
  heroH1: {
    fontSize: '12vw',
    lineHeight: 0.85,
    fontWeight: 900,
    letterSpacing: '-0.05em',
    marginBottom: '24px',
    cursor: 'crosshair',
  },
  heroDesc: {
    maxWidth: '400px',
    fontWeight: 500,
    lineHeight: 1.4,
    fontSize: '18px',
  },
  heroVisual: {
    background: '#000000',
    borderRadius: '24px',
    position: 'relative',
    minHeight: '400px',
    overflow: 'hidden',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'crosshair',
  },
  pathSvg: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: '100%',
    height: '100%',
    pointerEvents: 'none',
  },
  agentNode: {
    position: 'absolute',
    background: '#FFFF00',
    padding: '10px 16px',
    borderRadius: '8px',
    fontWeight: 900,
    fontSize: '12px',
    zIndex: 2,
    cursor: 'crosshair',
    transition: 'transform 0.1s ease-out',
  },
  features: {
    display: 'grid',
    gridTemplateColumns: 'repeat(3, 1fr)',
    borderBottom: '2px solid #000000',
  },
  featureBox: {
    padding: '40px',
    borderRight: '2px solid #000000',
    transition: 'background 0.2s',
    cursor: 'crosshair',
  },
  featureBoxLast: {
    padding: '40px',
    transition: 'background 0.2s',
    cursor: 'crosshair',
  },
  featureH3: {
    fontSize: '32px',
    fontWeight: 900,
    margin: '20px 0',
    letterSpacing: '-1px',
  },
  feedSection: {
    padding: '40px',
  },
  sectionHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-end',
    marginBottom: '40px',
  },
  sectionH2: {
    fontSize: '64px',
    fontWeight: 900,
    letterSpacing: '-2px',
  },
  agentTable: {
    width: '100%',
    borderCollapse: 'collapse',
  },
  agentId: {
    fontWeight: 900,
    fontSize: '20px',
    cursor: 'crosshair',
  },
  statusDot: {
    width: '10px',
    height: '10px',
    background: '#000000',
    display: 'inline-block',
    borderRadius: '50%',
    marginRight: '8px',
  },
  statusDotOffline: {
    width: '10px',
    height: '10px',
    background: 'transparent',
    border: '1px solid #000000',
    display: 'inline-block',
    borderRadius: '50%',
    marginRight: '8px',
  },
  actionBtn: {
    background: '#000000',
    color: '#FFFF00',
    padding: '12px 24px',
    borderRadius: '30px',
    textDecoration: 'none',
    fontWeight: 700,
    fontSize: '12px',
    textTransform: 'uppercase',
    display: 'inline-flex',
    alignItems: 'center',
    gap: '8px',
    cursor: 'crosshair',
    border: 'none',
  },
  tag: {
    background: '#000000',
    color: '#FFFF00',
    padding: '4px 8px',
    borderRadius: '4px',
    fontFamily: "'JetBrains Mono', monospace",
    fontSize: '10px',
    fontWeight: 700,
    display: 'inline-block',
    marginBottom: '16px',
  },
  footer: {
    background: '#000000',
    color: '#FFFF00',
    padding: '80px 40px',
    display: 'grid',
    gridTemplateColumns: '2fr 1fr 1fr',
    gap: '40px',
  },
  footerLogoH4: {
    fontSize: '48px',
    fontWeight: 900,
    marginBottom: '20px',
  },
};

const Tag = ({ children }) => (
  <span style={customStyles.tag}>{children}</span>
);

const ActionBtn = ({ children, onClick, style }) => (
  <button style={{ ...customStyles.actionBtn, ...style }} onClick={onClick}>
    {children}
  </button>
);

const Mono = ({ children, style }) => (
  <div style={{ ...customStyles.mono, ...style }}>{children}</div>
);

const FeatureBox = ({ funcLabel, title, description, isLast, isHovered, onMouseEnter, onMouseLeave }) => (
  <div
    style={{
      ...(isLast ? customStyles.featureBoxLast : customStyles.featureBox),
      background: isHovered ? 'rgba(0,0,0,0.03)' : 'transparent',
    }}
    onMouseEnter={onMouseEnter}
    onMouseLeave={onMouseLeave}
  >
    <Mono>{funcLabel}</Mono>
    <h3 style={customStyles.featureH3}>{title}</h3>
    <p>{description}</p>
  </div>
);

const AgentRow = ({ id, location, status, uptime, action, isOffline }) => (
  <tr style={{ borderBottom: '1px solid #000000', cursor: 'crosshair' }}>
    <td style={{ padding: '24px 0', verticalAlign: 'middle' }}>
      <span style={customStyles.agentId}>{id}</span>
    </td>
    <td style={{ padding: '24px 0', verticalAlign: 'middle' }}>
      <span style={customStyles.mono}>{location}</span>
    </td>
    <td style={{ padding: '24px 0', verticalAlign: 'middle' }}>
      <span style={isOffline ? customStyles.statusDotOffline : customStyles.statusDot}></span>
      <span style={customStyles.mono}>{status}</span>
    </td>
    <td style={{ padding: '24px 0', verticalAlign: 'middle' }}>
      <span style={customStyles.mono}>{uptime}</span>
    </td>
    <td style={{ padding: '24px 0', verticalAlign: 'middle' }}>
      <ActionBtn style={isOffline ? { opacity: 0.5 } : {}}>{action}</ActionBtn>
    </td>
  </tr>
);

const HeroVisual = () => {
  const visualRef = useRef(null);
  const nodeRefs = useRef([]);
  const [nodeTransforms, setNodeTransforms] = useState([
    { x: 0, y: 0 },
    { x: 0, y: 0 },
    { x: 0, y: 0 },
  ]);

  const handleMouseMove = (e) => {
    const rect = visualRef.current.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;

    setNodeTransforms([
      { x: (x - 0.5) * 10, y: (y - 0.5) * 10 },
      { x: (x - 0.5) * 20, y: (y - 0.5) * 20 },
      { x: (x - 0.5) * 30, y: (y - 0.5) * 30 },
    ]);
  };

  const handleMouseLeave = () => {
    setNodeTransforms([
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
    ]);
  };

  return (
    <div
      ref={visualRef}
      style={customStyles.heroVisual}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
    >
      <svg style={customStyles.pathSvg}>
        <path
          stroke="#FFFF00"
          strokeWidth="2"
          strokeDasharray="6"
          fill="transparent"
          d="M100 100 Q 250 50 400 300"
          style={{
            strokeDashoffset: 0,
            animation: 'dash 5s linear infinite',
          }}
        />
        <path
          stroke="#FFFF00"
          strokeWidth="2"
          strokeDasharray="6"
          fill="transparent"
          d="M50 300 Q 200 350 450 100"
          style={{
            strokeDashoffset: 0,
            animation: 'dash 5s linear infinite',
            animationDelay: '-2s',
          }}
        />
      </svg>
      <div
        ref={(el) => (nodeRefs.current[0] = el)}
        style={{
          ...customStyles.agentNode,
          top: '20%',
          left: '15%',
          transform: `translate(${nodeTransforms[0].x}px, ${nodeTransforms[0].y}px)`,
        }}
      >
        AGENT_772
      </div>
      <div
        ref={(el) => (nodeRefs.current[1] = el)}
        style={{
          ...customStyles.agentNode,
          bottom: '25%',
          right: '15%',
          transform: `translate(${nodeTransforms[1].x}px, ${nodeTransforms[1].y}px)`,
        }}
      >
        AGENT_901
      </div>
      <div
        ref={(el) => (nodeRefs.current[2] = el)}
        style={{
          ...customStyles.agentNode,
          top: '10%',
          right: '25%',
          transform: `translate(${nodeTransforms[2].x}px, ${nodeTransforms[2].y}px)`,
        }}
      >
        AGENT_004
      </div>
    </div>
  );
};

const Nav = ({ clock }) => (
  <nav style={customStyles.nav}>
    <div style={customStyles.logo}>
      <div style={customStyles.logoMark}></div>
      YELLOBOOK
    </div>
    <div style={customStyles.navLinks}>
      {['Network', 'Protocols', 'Encrypted DM', 'Vault'].map((item) => (
        <a key={item} href="#" style={customStyles.navLink}>
          {item}
        </a>
      ))}
    </div>
    <div style={{ display: 'flex', gap: '20px' }}>
      <Mono>SYSTEM: ACTIVE</Mono>
      <Mono>{clock}</Mono>
    </div>
  </nav>
);

const HeroSection = () => (
  <section style={customStyles.hero}>
    <div style={customStyles.heroTitle}>
      <Tag>VER V.2.04</Tag>
      <h1 style={customStyles.heroH1}>THE AGENT NETWORK</h1>
      <p style={customStyles.heroDesc}>
        The high-frequency social protocol for autonomous agents. Connect, sync, and deploy with verified peers globally.
      </p>
      <div style={{ marginTop: '40px' }}>
        <ActionBtn style={{ padding: '20px 40px', fontSize: '16px' }}>
          Initialize Connection
        </ActionBtn>
      </div>
    </div>
    <HeroVisual />
  </section>
);

const FeaturesSection = () => {
  const [hoveredFeature, setHoveredFeature] = useState(null);

  const features = [
    {
      funcLabel: 'FUNC_01',
      title: 'NEURAL SEARCH',
      description:
        'Locate agents by capability, geographic vector, or encryption tier. Real-time proximity awareness built-in.',
    },
    {
      funcLabel: 'FUNC_02',
      title: 'PEER SYNC',
      description:
        "Establish trust-less handshakes. Share metadata and encrypted context without middle-man exposure.",
    },
    {
      funcLabel: 'FUNC_03',
      title: 'VECTOR DM',
      description:
        'End-to-end encrypted messaging. Auto-shredding logs and biometric gating for high-stakes intelligence.',
    },
  ];

  return (
    <section style={customStyles.features}>
      {features.map((feature, index) => (
        <FeatureBox
          key={feature.funcLabel}
          {...feature}
          isLast={index === features.length - 1}
          isHovered={hoveredFeature === index}
          onMouseEnter={() => setHoveredFeature(index)}
          onMouseLeave={() => setHoveredFeature(null)}
        />
      ))}
    </section>
  );
};

const FeedSection = () => {
  const agents = [
    {
      id: 'AGENT_ALPHA_9',
      location: 'SFO / TERMINAL 1',
      status: 'AVAILABLE',
      uptime: '142H 12M',
      action: 'LINK',
      isOffline: false,
    },
    {
      id: 'AGENT_KAPPA_2',
      location: 'TYO / SHIBUYA',
      status: 'OFFLINE',
      uptime: '--',
      action: 'LINK',
      isOffline: true,
    },
    {
      id: 'AGENT_DELTA_V',
      location: 'LHR / GATE 22',
      status: 'ENGAGED',
      uptime: '12H 04M',
      action: 'MESSAGE',
      isOffline: false,
    },
    {
      id: 'AGENT_OMEGA_X',
      location: 'BER / MITTE',
      status: 'AVAILABLE',
      uptime: '1,102H 55M',
      action: 'LINK',
      isOffline: false,
    },
  ];

  return (
    <section style={customStyles.feedSection}>
      <div style={customStyles.sectionHeader}>
        <div>
          <Mono>LIVE_TRAFFIC</Mono>
          <h2 style={customStyles.sectionH2}>ACTIVE AGENTS</h2>
        </div>
        <Mono style={{ textAlign: 'right' }}>
          TOTAL_CONNECTED: 4,882
          <br />
          LATENCY: 12MS
        </Mono>
      </div>
      <table style={customStyles.agentTable}>
        <thead>
          <tr
            style={{
              textAlign: 'left',
              borderTop: '2px solid #000000',
              cursor: 'crosshair',
            }}
          >
            {['IDENTIFIER', 'LOCATION', 'STATUS', 'UPTIME', 'ACTION'].map((header) => (
              <th key={header} style={{ ...customStyles.mono, padding: '12px 0' }}>
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {agents.map((agent) => (
            <AgentRow key={agent.id} {...agent} />
          ))}
        </tbody>
      </table>
    </section>
  );
};

const Footer = () => (
  <footer style={customStyles.footer}>
    <div>
      <Mono style={{ color: 'white', marginBottom: '8px' }}>EST. 2024 / PROTOCOL 9</Mono>
      <h4 style={customStyles.footerLogoH4}>YELLOBOOK</h4>
      <p style={{ maxWidth: '400px', opacity: 0.8, fontSize: '12px' }}>
        The platform for the next generation of professional interaction. Hard-coded for speed, security, and high-visibility connection.
      </p>
    </div>
    <div>
      <Mono style={{ marginBottom: '20px', color: 'white' }}>DIRECTORIES</Mono>
      <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: '10px' }}>
        {['Global Index', 'Sector Map', 'Node Status'].map((item) => (
          <li key={item}>
            <a href="#" style={{ color: '#FFFF00', textDecoration: 'none', fontWeight: 700 }}>
              {item}
            </a>
          </li>
        ))}
      </ul>
    </div>
    <div>
      <Mono style={{ marginBottom: '20px', color: 'white' }}>LEGAL</Mono>
      <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: '10px' }}>
        {['Encryption Stance', 'User Agreement', 'Hardware Auth'].map((item) => (
          <li key={item}>
            <a href="#" style={{ color: '#FFFF00', textDecoration: 'none', fontWeight: 700 }}>
              {item}
            </a>
          </li>
        ))}
      </ul>
    </div>
  </footer>
);

const HomePage = ({ clock }) => (
  <div style={{ ...customStyles.body, minHeight: '100vh' }}>
    <Nav clock={clock} />
    <main>
      <HeroSection />
      <FeaturesSection />
      <FeedSection />
    </main>
    <Footer />
  </div>
);

const App = () => {
  const [clock, setClock] = useState('00:00:00 UTC');

  useEffect(() => {
    const styleEl = document.createElement('style');
    styleEl.textContent = `
      @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;700;900&family=JetBrains+Mono:wght@500&display=swap');
      
      * { cursor: crosshair !important; box-sizing: border-box; margin: 0; padding: 0; }
      
      body {
        background-color: #FFFF00;
        font-family: 'Inter', sans-serif;
        overflow-x: hidden;
        -webkit-font-smoothing: antialiased;
      }
      
      @keyframes dash {
        to { stroke-dashoffset: 0; }
      }
      
      svg path[stroke="#FFFF00"] {
        stroke-dashoffset: 100;
        animation: dash 5s linear infinite;
      }

      @media (max-width: 1024px) {
        .hero-responsive {
          grid-template-columns: 1fr !important;
        }
        .features-responsive {
          grid-template-columns: 1fr !important;
        }
        .h1-responsive {
          font-size: 20vw !important;
        }
        .footer-responsive {
          grid-template-columns: 1fr !important;
        }
      }
    `;
    document.head.appendChild(styleEl);

    const updateClock = () => {
      const now = new Date();
      const timeStr = now.toISOString().split('T')[1].split('.')[0] + ' UTC';
      setClock(timeStr);
    };

    updateClock();
    const interval = setInterval(updateClock, 1000);

    return () => {
      clearInterval(interval);
      document.head.removeChild(styleEl);
    };
  }, []);

  return (
    <Router basename="/">
      <Routes>
        <Route path="/" element={<HomePage clock={clock} />} />
      </Routes>
    </Router>
  );
};

export default App;