import { Link } from 'react-router-dom';

export default function NotFound() {
  return (
    <main style={styles.container}>
      <div style={styles.content}>
        <h1 style={styles.code}>404</h1>
        <h2 style={styles.title}>Page Not Found</h2>
        <p style={styles.message}>
          Sorry, the page you are looking for does not exist or may have been moved.
        </p>
        <Link to="/dashboard" style={styles.button}>
          Back to Dashboard
        </Link>
      </div>
    </main>
  );
}

const styles = {
  container: {
    minHeight: '100vh',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '24px',
    background: '#f8fafc',
    textAlign: 'center',
  },
  content: {
    maxWidth: '480px',
  },
  code: {
    margin: 0,
    color: '#315bea',
    fontSize: 'clamp(72px, 15vw, 120px)',
    fontWeight: 800,
    lineHeight: 1,
  },
  title: {
    margin: '20px 0 10px',
    color: '#172033',
    fontSize: '28px',
  },
  message: {
    marginBottom: '28px',
    color: '#64748b',
    fontSize: '16px',
    lineHeight: 1.6,
  },
  button: {
    display: 'inline-block',
    padding: '12px 22px',
    borderRadius: '8px',
    background: '#315bea',
    color: '#ffffff',
    textDecoration: 'none',
    fontWeight: 600,
  },
};
