import type { InterceptorDefinitionMap } from '@/types/interceptor.types';

import { FIXTURE_INTERCEPTORS } from './fixtures/interceptors.fixture';

/**
 * Плоский реестр Interceptor definitions.
 *
 * Interceptors собираются отдельно от Actions и не появляются в списке кнопок.
 * System `forceExit` не является authored definition и в реестре отсутствует.
 */
export const INTERCEPTOR_DEFINITIONS: InterceptorDefinitionMap = { ...FIXTURE_INTERCEPTORS };
