import JSON5 from 'json5'
import rawAuthConfig from '../../../common/defines/auth_defines.json5?raw'
import { onConfigUpdate } from './config_hot_reload'
import type { AuthConfig, AuthEmailConfig, AuthEmailProvider, AuthGoogleOAuthConfig } from './auth_types'

export type { AuthConfig, AuthEmailConfig, AuthEmailProvider, AuthGoogleOAuthConfig }

export let AUTH_CONFIG: AuthConfig = JSON5.parse(rawAuthConfig)

//Keep in-place object reference synchronised on hot reload
onConfigUpdate('auth', (arg0_next_config) => {
  if (arg0_next_config && typeof arg0_next_config === 'object')
    Object.assign(AUTH_CONFIG, arg0_next_config)
})
