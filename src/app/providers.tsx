'use client'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState, useEffect, type ReactNode } from 'react'
import { initImageService } from '@/lib/image-service'
import { repairEnglishDefaultDocuments } from '@/lib/repair-default-documents'

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            refetchOnWindowFocus: false,
            retry: 1,
          },
        },
      }),
  )

  useEffect(() => {
    initImageService().catch((err) => {
      console.warn('[Providers] initImageService failed:', err)
    })
    void repairEnglishDefaultDocuments()
  }, [])

  return (
    <QueryClientProvider client={queryClient}>
      {children}
    </QueryClientProvider>
  )
}
