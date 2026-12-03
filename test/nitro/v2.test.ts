import { unconfiguredSuite } from '../utils/unconfigured'
import { nitroSuite } from './suite'

nitroSuite('nitro-v2', 'nitropack/types', { adapter: 'fs', versions: 0 })
unconfiguredSuite('nitro-v2')
