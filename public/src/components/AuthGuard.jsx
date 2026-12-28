import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import useAuth from '../hooks/useAuth.js'

// The login brings the person back to the page they asked for (an e-mail links „Moje zapisy”).
export default function AuthGuard({ children }) {
  const { user, loading } = useAuth()
  const navigate = useNavigate()
  const { pathname, search } = useLocation()

  useEffect(() => {
    if (!loading && !user) {
      navigate(`/login?from=${encodeURIComponent(pathname + search)}`, { replace: true })
    }
  }, [user, loading, navigate, pathname, search])

  if (loading || !user) return null
  return children
}
