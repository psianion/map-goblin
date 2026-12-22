import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Dev lane port 5604, beside the server, canvas and table on 5600-5602.
export default defineConfig({ plugins: [react()], server: { port: 5604, strictPort: true } })
