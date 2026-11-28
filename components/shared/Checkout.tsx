"use client"

import { useEffect, useState } from "react"
import { useToast } from "@/hooks/use-toast"
import { checkoutCredits } from "@/lib/actions/transaction.actions"

const Checkout = ({ plan }: { plan: string }) => {
  const { toast } = useToast()
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    const query = new URLSearchParams(window.location.search)
    if (query.get("success")) {
      toast({ title: "Payment successful! Your credits will appear shortly." })
    }
    if (query.get("canceled")) {
      toast({ title: "Payment canceled. You can checkout whenever you're ready." })
    }
  }, [])

  const onCheckout = async () => {
    if (loading) return
    setLoading(true)
    try {
      await checkoutCredits({ plan })
    } catch (err) {
      toast({ title: "Could not start checkout", description: "Please try again." })
      setLoading(false)
    }
  }

  return (
    <button
      type="button"
      onClick={onCheckout}
      disabled={loading}
      className="plan-card-cta plan-card-cta--paid"
    >
      {/* Card icon */}
      <svg width="13" height="13" viewBox="0 0 13 13" fill="none" aria-hidden="true">
        <rect x="1" y="3" width="11" height="8" rx="1.5" stroke="currentColor" strokeWidth="1.3"/>
        <path d="M1 6h11" stroke="currentColor" strokeWidth="1.3"/>
      </svg>
      {loading ? "Redirecting…" : "Buy Credits"}
    </button>
  )
}

export default Checkout