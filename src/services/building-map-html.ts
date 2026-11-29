import type { RouteLocation } from '../core/types'
import type { Theme } from '../theme'

const amapKey = process.env.EXPO_PUBLIC_AMAP_JS_KEY?.trim()
const amapSecurityCode = process.env.EXPO_PUBLIC_AMAP_SECURITY_CODE?.trim()
export const hasBuildingMap = Boolean(
  amapKey && amapSecurityCode && !amapKey.startsWith('replace_with_') && !amapSecurityCode.startsWith('replace_with_'),
)

const defaultCenter = { longitude: 118.0253, latitude: 27.7559 }
const amapPreviewOrigin = 'https://www.amap.com'
const previewPath = '/ssr/embed/'

function validCoordinates(location: RouteLocation | undefined): location is RouteLocation {
  return !!location && Number.isFinite(location.longitude) && Math.abs(location.longitude) <= 180 &&
    Number.isFinite(location.latitude) && Math.abs(location.latitude) <= 90
}

export function buildingMapPreviewUrl(query: string, location?: RouteLocation) {
  // The embedded view expects AMap coordinates. Device GPS coordinates need conversion.
  const { longitude, latitude } = validCoordinates(location) && location.source === 'map' ? location : defaultCenter
  const keyword = query.trim()
  const params = `lng=${longitude}&lat=${latitude}&platform=pc&src=steploop`
  return keyword
    ? `${amapPreviewOrigin}${previewPath}search?${params}&keyword=${encodeURIComponent(keyword)}`
    : `${amapPreviewOrigin}${previewPath}view?${params}&zoom=16`
}

export function isBuildingMapPreviewUrl(url: string) {
  try {
    const target = new URL(url)
    return target.origin === amapPreviewOrigin && !target.username && !target.password &&
      (target.pathname === previewPath + 'view' || target.pathname === previewPath + 'search')
  } catch {
    return false
  }
}

type MapTheme = Pick<Theme, 'paper' | 'brand' | 'onBrand' | 'isDark'>

export function buildingMapHtml(theme: MapTheme, initial?: RouteLocation) {
  const location = validCoordinates(initial) ? initial : undefined
  const mapCenter = location?.source === 'map' ? location : defaultCenter
  const gpsCenter = location?.source === 'gps' ? [location.longitude, location.latitude] : null
  const security = JSON.stringify(amapSecurityCode ?? '').replace(/</g, '\\u003c')
  const mapStyle = theme.isDark ? 'amap://styles/dark' : 'amap://styles/normal'
  return `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  html,body,#map{height:100%;width:100%;margin:0;background:${theme.paper}}
  #pin{position:absolute;left:50%;top:50%;transform:translate(-50%,-100%);pointer-events:none;z-index:2}
</style>
<div id="map" aria-label="楼栋选点地图"></div>
<svg id="pin" width="34" height="44" viewBox="-1 -1 34 44" aria-hidden="true">
  <path fill="${theme.brand}" stroke="${theme.onBrand}" stroke-width="1.5" d="M16 0C7 0 0 7 0 16C0 27 16 42 16 42S32 27 32 16C32 7 25 0 16 0Z"/>
  <circle cx="16" cy="16" r="6" fill="${theme.onBrand}"/>
</svg>
<script>
  const send = data => window.ReactNativeWebView?.postMessage(JSON.stringify(data));
  const failMap = () => { send({type:'map-error'}); };
  window.onerror = failMap;
  window._AMapSecurityConfig = {securityJsCode:${security}};
</script>
<script src="https://webapi.amap.com/maps?v=2.0&amp;key=${encodeURIComponent(amapKey ?? '')}" onerror="failMap()"></script>
<script>
try { (() => {
  if (typeof AMap === 'undefined') { failMap(); return; }
  const map = new AMap.Map('map', {
    center:${JSON.stringify([mapCenter.longitude, mapCenter.latitude])}, zoom:16, viewMode:'2D', resizeEnable:true,
    mapStyle:${JSON.stringify(mapStyle)}
  });
  let geocoder;
  let ready = false;
  let selected = ${location?.source === 'map'};
  let revision = 0;
  let lastPoint;
  let addressTimer;
  let activeSearch;
  let locateId;

  const finitePoint = (lng, lat) => Number.isFinite(lng) && Math.abs(lng) <= 180 && Number.isFinite(lat) && Math.abs(lat) <= 90;
  const usablePoint = point => point && typeof point.getLng === 'function' && typeof point.getLat === 'function' &&
    finitePoint(point.getLng(), point.getLat());

  function cancelSearch() {
    if (!activeSearch) return;
    clearTimeout(activeSearch.timer);
    activeSearch = undefined;
  }
  function startMoving() {
    if (activeSearch) {
      send({type:'search-error', id:activeSearch.id, message:'地图位置已改变，请重新搜索。'});
      cancelSearch();
    }
    revision++;
    clearTimeout(addressTimer);
    if (selected) send({type:'moving'});
  }
  function pick(point, address) {
    if (!ready || !usablePoint(point)) return;
    const lng = point.getLng(), lat = point.getLat();
    lastPoint = [lng, lat];
    const id = ++revision;
    clearTimeout(addressTimer);
    send({type:'point', latitude:lat, longitude:lng, address});
    if (address || !geocoder) return;
    addressTimer = setTimeout(() => {
      geocoder.getAddress([lng,lat], (status, result) => {
        if (id !== revision || status !== 'complete') return;
        const found = result && result.regeocode && result.regeocode.formattedAddress;
        if (found) send({type:'point', latitude:lat, longitude:lng, address:found});
      });
    }, 320);
  }
  function centerOn(point, address) {
    if (!usablePoint(point)) return;
    selected = true;
    startMoving();
    pick(point, address);
    map.setZoomAndCenter(17, point, true);
  }
  map.on('complete', () => {
    if (ready) return;
    ready = true;
    send({type:'map-ready'});
    const initialAddress = ${JSON.stringify(location?.address ?? '').replace(/</g, '\\u003c')};
    const initialGps = ${JSON.stringify(gpsCenter)};
    if (selected) pick(map.getCenter(), initialAddress);
    if (initialGps) {
      const id = revision;
      AMap.convertFrom(initialGps, 'gps', (status, result) => {
        const point = result && result.locations && result.locations[0];
        if (id === revision && !activeSearch && locateId === undefined && status === 'complete' && point) {
          centerOn(point, initialAddress);
        }
      });
    }
  });
  AMap.plugin(['AMap.Geocoder','AMap.Scale'], () => {
    geocoder = new AMap.Geocoder({extensions:'base'});
    map.addControl(new AMap.Scale());
    send({type:'search-ready'});
  });
  map.on('dragstart', () => { selected = true; startMoving(); });
  map.on('dragend', () => pick(map.getCenter()));
  map.on('click', event => centerOn(event.lnglat));
  map.on('zoomend', () => {
    if (!selected) return;
    const center = map.getCenter();
    if (!lastPoint || Math.abs(center.getLng() - lastPoint[0]) > 0.000001 ||
      Math.abs(center.getLat() - lastPoint[1]) > 0.000001) pick(center);
  });

  window.cancelLocationSearch = cancelSearch;
  window.searchBuildingAddress = (query, id) => {
    cancelSearch();
    if (!ready || !geocoder) return;
    const request = {id, timer:setTimeout(() => fail('搜索超时，请检查网络后重试。'), 10000)};
    activeSearch = request;
    function fail(message) {
      if (activeSearch !== request) return;
      cancelSearch();
      send({type:'search-error', id, message});
    }
    geocoder.getLocation(query, (status, result) => {
      if (activeSearch !== request) return;
      const match = result && result.geocodes && result.geocodes[0];
      if (status === 'error') {
        fail('高德地址搜索暂不可用，可以重试或在地图上选点。');
        return;
      }
      if (status !== 'complete' || !match || !usablePoint(match.location)) {
        fail('没有找到这个地址，请输入城市和更具体的地址。');
        return;
      }
      cancelSearch();
      centerOn(match.location, match.formattedAddress);
      send({type:'search-done', id});
    });
  };
  window.cancelBuildingLocate = () => { locateId = undefined; };
  window.locateBuildingMap = (lng,lat,id) => {
    if (!finitePoint(lng, lat)) { send({type:'locate-error', id}); return; }
    locateId = id;
    AMap.convertFrom([lng,lat], 'gps', (status, result) => {
      if (locateId !== id) return;
      locateId = undefined;
      const point = result && result.locations && result.locations[0];
      if (status === 'complete' && usablePoint(point)) {
        centerOn(point);
        send({type:'locate-done', id});
      } else send({type:'locate-error', id});
    });
  };
})(); } catch (error) { failMap(); }
</script>
</html>`
}
