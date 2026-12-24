import { defineStore } from 'pinia'

export const useAuthStore = defineStore('auth', {
  state: () => ({
    token: localStorage.getItem('accessToken') || '',
    userId: localStorage.getItem('userId') || '',
    username: localStorage.getItem('username') || '',
    realName: localStorage.getItem('realName') || '',
    role: localStorage.getItem('role') || ''
  }),
  getters: {
    isAdmin: s => s.role === 'ADMIN',
    isDoctor: s => s.role === 'DOCTOR',
    displayName: s => s.realName || s.username || ''
  },
  actions: {
    setLogin(data) {
      this.token = data.token
      this.userId = data.userId
      this.username = data.username
      this.realName = data.realName || ''
      this.role = data.role
      localStorage.setItem('accessToken', data.token)
      localStorage.setItem('userId', data.userId)
      localStorage.setItem('username', data.username)
      localStorage.setItem('realName', this.realName)
      localStorage.setItem('role', data.role)
    },
    syncFromStorage() {
      this.token = localStorage.getItem('accessToken') || ''
      this.userId = localStorage.getItem('userId') || ''
      this.username = localStorage.getItem('username') || ''
      this.realName = localStorage.getItem('realName') || ''
      this.role = localStorage.getItem('role') || ''
    },
    logout() {
      localStorage.removeItem('accessToken')
      localStorage.removeItem('userId')
      localStorage.removeItem('username')
      localStorage.removeItem('realName')
      localStorage.removeItem('role')
      this.$reset()
    }
  }
})
