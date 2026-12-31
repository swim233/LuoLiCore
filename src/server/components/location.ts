import { locationRoutes } from '../location/api.js';
import type { LocationService } from '../location/service.js';
import { createLocationTools } from '../location/tool.js';
import { locationToolNames } from '../tool-names.js';
import { declareComponent } from './component.js';

declare module './component.js' {
  interface Offers {
    location: LocationService;
  }
}

/** 位置（见 ../location/service.ts），还没迁。关着网页服务时没有；只在用户自己的会话里给，worker 没有 */
export const location = declareComponent({
  name: 'location',
  routes: locationRoutes,
  tools: {
    groups: [
      {
        id: 'location',
        title: '位置',
        desc: '查询用户的位置、历史位置和原始位置记录，调整手机上报位置的间隔。',
        tools: locationToolNames,
        worker: false,
      },
    ],
    define: (location) => createLocationTools(location),
    withheld: (location, conversation) => location.withheld(conversation),
  },
});
