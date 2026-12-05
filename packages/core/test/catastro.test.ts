import { DOMParser } from '@xmldom/xmldom';
import { describe, expect, it } from 'vitest';
import {
  buildingWfsUrl,
  catastroErrorText,
  facadePhotoUrl,
  isCatastroUrl,
  parcelWfsUrl,
  parseBuildings,
  parseParcel,
  parsePropertyData,
  parseRcAtPoint,
  propertyDataUrl,
  rcAtPointUrl,
  sedeFichaUrl,
  sedeMapUrl,
} from '../src/catastro/catastro.js';
import { setXmlParser } from '../src/io/index.js';

setXmlParser(DOMParser as never);

// Ejemplos con la estructura de las respuestas del Catastro (OVCCoordenadas, OVCCallejero y WFS INSPIRE)
const RCCOOR = `<?xml version="1.0" encoding="utf-8"?>
<consulta_coordenadas xmlns="http://www.catastro.meh.es/">
  <control><cucoor>1</cucoor><cuerr>0</cuerr></control>
  <coordenadas><coord>
    <pc><pc1>9872023</pc1><pc2>VH5797S</pc2></pc>
    <geo><xcen>-3.7038</xcen><ycen>40.4168</ycen><srs>EPSG:4326</srs></geo>
    <ldt>CL MAYOR 1 MADRID (MADRID)</ldt>
  </coord></coordenadas>
</consulta_coordenadas>`;

const RCCOOR_DIST = `<consulta_coordenadas_distancias xmlns="http://www.catastro.meh.es/">
  <control><cucoor>2</cucoor></control>
  <coordenadas_distancias><coordd><lpcd>
    <pcd><pc><pc1>1111111</pc1><pc2>AA1111A</pc2></pc><ldt>CL B 2</ldt><dis>23.4</dis></pcd>
    <pcd><pc><pc1>2222222</pc1><pc2>BB2222B</pc2></pc><ldt>CL A 1</ldt><dis>8.1</dis></pcd>
  </lpcd></coordd></coordenadas_distancias>
</consulta_coordenadas_distancias>`;

const ERROR = `<consulta_coordenadas xmlns="http://www.catastro.meh.es/"><control><cuerr>1</cuerr></control><lerr><err><cod>13</cod><des>LA COORDENADA NO ESTÁ EN NINGUNA PARCELA</des></err></lerr></consulta_coordenadas>`;

const DNP_UNO = `<consulta_dnp xmlns="http://www.catastro.meh.es/">
  <control><cudnp>1</cudnp><cucons>2</cucons></control>
  <bico>
    <bi>
      <idbi><cn>UR</cn><rc><pc1>9872023</pc1><pc2>VH5797S</pc2><car>0001</car><cc1>W</cc1><cc2>X</cc2></rc></idbi>
      <ldt>CL MAYOR 1 Es:1 Pl:02 Pt:A 28013 MADRID (MADRID)</ldt>
      <debi><luso>Residencial</luso><sfc>120</sfc><cpt>2,500000</cpt><ant>1965</ant></debi>
    </bi>
    <lcons>
      <cons><lcd>VIVIENDA</lcd><dt><lourb><loint><es>1</es><pt>02</pt><pu>A</pu></loint></lourb></dt><dfcons><stl>98</stl></dfcons></cons>
      <cons><lcd>ELEMENTOS COMUNES</lcd><dfcons><stl>22</stl></dfcons></cons>
    </lcons>
  </bico>
</consulta_dnp>`;

const DNP_RUSTICA = `<consulta_dnp xmlns="http://www.catastro.meh.es/">
  <bico><bi><idbi><cn>RU</cn><rc><pc1>28079A0</pc1><pc2>0100001</pc2><car>0000</car><cc1>R</cc1><cc2>T</cc2></rc></idbi><ldt>Polígono 1 Parcela 1 LA VEGA. MADRID (MADRID)</ldt><debi><luso>Agrario</luso></debi></bi>
  <lspr><spr><cspr>a</cspr><dspr><ccc>C-</ccc><dcc>Labor o labradío secano</dcc><ip>02</ip><ssp>12500</ssp></dspr></spr><spr><cspr>b</cspr><dspr><dcc>Pastos</dcc><ip>01</ip><ssp>3400</ssp></dspr></spr></lspr></bico>
</consulta_dnp>`;

const DNP_VARIOS = `<consulta_dnp xmlns="http://www.catastro.meh.es/">
  <control><cudnp>2</cudnp></control>
  <lrcdnp>
    <rcdnp><rc><pc1>9872023</pc1><pc2>VH5797S</pc2><car>0001</car><cc1>W</cc1><cc2>X</cc2></rc><dt><locs><lous><lourb><loint><es>1</es><pt>01</pt><pu>A</pu></loint></lourb></lous></locs></dt></rcdnp>
    <rcdnp><rc><pc1>9872023</pc1><pc2>VH5797S</pc2><car>0002</car><cc1>E</cc1><cc2>M</cc2></rc><dt><locs><lous><lourb><loint><es>1</es><pt>01</pt><pu>B</pu></loint></lourb></lous></locs></dt></rcdnp>
  </lrcdnp>
</consulta_dnp>`;

const PARCEL = `<wfs:FeatureCollection xmlns:wfs="http://www.opengis.net/wfs/2.0" xmlns:gml="http://www.opengis.net/gml/3.2" xmlns:cp="http://inspire.ec.europa.eu/schemas/cp/4.0">
  <wfs:member><cp:CadastralParcel gml:id="ES.SDGC.CP.9872023VH5797S">
    <cp:areaValue uom="m2">640</cp:areaValue>
    <cp:geometry><gml:MultiSurface><gml:surfaceMember><gml:Surface><gml:patches><gml:PolygonPatch>
      <gml:exterior><gml:LinearRing><gml:posList>40.4168 -3.7038 40.4168 -3.7030 40.4174 -3.7030 40.4174 -3.7038 40.4168 -3.7038</gml:posList></gml:LinearRing></gml:exterior>
    </gml:PolygonPatch></gml:patches></gml:Surface></gml:surfaceMember></gml:MultiSurface></cp:geometry>
    <cp:label>23</cp:label>
    <cp:nationalCadastralReference>9872023VH5797S</cp:nationalCadastralReference>
  </cp:CadastralParcel></wfs:member>
</wfs:FeatureCollection>`;

const BUILDING = `<wfs:FeatureCollection xmlns:wfs="http://www.opengis.net/wfs/2.0" xmlns:bu-ext2d="http://inspire.jrc.ec.europa.eu/schemas/bu-ext2d/2.0" xmlns:bu-core2d="http://inspire.jrc.ec.europa.eu/schemas/bu-core2d/2.0" xmlns:xlink="http://www.w3.org/1999/xlink">
  <wfs:member><bu-ext2d:Building>
    <bu-core2d:conditionOfConstruction>functional</bu-core2d:conditionOfConstruction>
    <bu-core2d:dateOfConstruction><bu-core2d:DateOfEvent><bu-core2d:beginning>1965-01-01T00:00:00</bu-core2d:beginning></bu-core2d:DateOfEvent></bu-core2d:dateOfConstruction>
    <bu-ext2d:currentUse>1_residential</bu-ext2d:currentUse>
    <bu-ext2d:numberOfBuildingUnits>12</bu-ext2d:numberOfBuildingUnits>
    <bu-ext2d:numberOfDwellings>10</bu-ext2d:numberOfDwellings>
    <bu-ext2d:numberOfFloorsAboveGround>6</bu-ext2d:numberOfFloorsAboveGround>
    <bu-ext2d:officialArea><bu-ext2d:OfficialArea><bu-ext2d:value uom="m2">1450</bu-ext2d:value></bu-ext2d:OfficialArea></bu-ext2d:officialArea>
  </bu-ext2d:Building></wfs:member>
</wfs:FeatureCollection>`;

describe('Catastro', () => {
  it('reconoce los servicios del Catastro por su servidor', () => {
    expect(isCatastroUrl('https://ovc.catastro.meh.es/Cartografia/WMS/ServidorWMS.aspx')).toBe(true);
    expect(isCatastroUrl('https://ovc.catastro.hacienda.gob.es/cartografia/INSPIRE/spadgcwms.aspx')).toBe(true);
    expect(isCatastroUrl('https://www.ign.es/wms-inspire/ign-base')).toBe(false);
    expect(isCatastroUrl('https://catastro.ejemplo.com/wms')).toBe(false);
    expect(isCatastroUrl(undefined)).toBe(false);
  });

  it('URL de las consultas, la foto y los enlaces a la Sede', () => {
    const u = new URL(rcAtPointUrl([-3.7038, 40.4168]));
    expect(u.pathname).toMatch(/Consulta_RCCOOR$/);
    expect(Object.fromEntries(u.searchParams)).toEqual({ SRS: 'EPSG:4326', Coordenada_X: '-3.7038', Coordenada_Y: '40.4168' });
    expect(new URL(propertyDataUrl('9872023 vh5797s 0001wx')).searchParams.get('RC')).toBe('9872023VH5797S0001WX');
    expect(facadePhotoUrl('9872023VH5797S0001WX')).toMatch(/ReferenciaCatastral=9872023VH5797S$/);
    expect(sedeFichaUrl('9872023VH5797S0001WX')).toBe('https://www1.sedecatastro.gob.es/CYCBienInmueble/OVCListaBienes.aspx?rc1=9872023&rc2=VH5797S');
    expect(sedeMapUrl('9872023VH5797S')).toContain('refcat=9872023VH5797S');
    expect(new URL(parcelWfsUrl('9872023VH5797S0001WX')).searchParams.get('refcat')).toBe('9872023VH5797S');
    expect(new URL(buildingWfsUrl('9872023VH5797S')).pathname).toBe('/INSPIRE/wfsBU.aspx');
  });

  it('referencia catastral en un punto, las cercanas ordenadas por distancia, y el error del servicio', () => {
    expect(parseRcAtPoint(RCCOOR)).toEqual({ candidates: [{ rc: '9872023VH5797S', address: 'CL MAYOR 1 MADRID (MADRID)' }] });
    expect(parseRcAtPoint(RCCOOR_DIST).candidates).toEqual([
      { rc: '2222222BB2222B', address: 'CL A 1', distance: 8.1 },
      { rc: '1111111AA1111A', address: 'CL B 2', distance: 23.4 },
    ]);
    expect(parseRcAtPoint(ERROR)).toEqual({ candidates: [], error: 'LA COORDENADA NO ESTÁ EN NINGUNA PARCELA' });
  });

  it('datos del inmueble: urbano con construcciones, rústico con cultivos, y lista de inmuebles', () => {
    const uno = parsePropertyData(DNP_UNO).property!;
    expect(uno).toMatchObject({ rc: '9872023VH5797S0001WX', kind: 'Urbano', use: 'Residencial', builtArea: 120, share: 2.5, year: 1965 });
    expect(uno.address).toContain('CL MAYOR 1');
    expect(uno.units).toEqual([
      { use: 'VIVIENDA', location: 'Esc. 1 · Pl. 02 · Pt. A', area: 98 },
      { use: 'ELEMENTOS COMUNES', location: '', area: 22 },
    ]);
    const rus = parsePropertyData(DNP_RUSTICA).property!;
    expect(rus).toMatchObject({ kind: 'Rústico', use: 'Agrario', builtArea: null, year: null });
    expect(rus.crops).toEqual([
      { id: 'a', crop: 'Labor o labradío secano', intensity: '02', area: 12500 },
      { id: 'b', crop: 'Pastos', intensity: '01', area: 3400 },
    ]);
    expect(parsePropertyData(DNP_VARIOS).list).toEqual([
      { rc: '9872023VH5797S0001WX', address: 'Esc. 1 · Pl. 01 · Pt. A' },
      { rc: '9872023VH5797S0002EM', address: 'Esc. 1 · Pl. 01 · Pt. B' },
    ]);
    expect(parsePropertyData(ERROR).error).toBe('LA COORDENADA NO ESTÁ EN NINGUNA PARCELA');
  });

  it('parcela del WFS INSPIRE como polígono en longitud/latitud, y datos del edificio', () => {
    const f = parseParcel(PARCEL)!;
    expect(f.properties).toEqual({ refcat: '9872023VH5797S', superficie: 640, etiqueta: '23' });
    expect(f.geometry.type).toBe('Polygon');
    expect((f.geometry.coordinates as number[][][])[0]![0]).toEqual([-3.7038, 40.4168]);
    expect(parseParcel('<wfs:FeatureCollection xmlns:wfs="http://www.opengis.net/wfs/2.0"/>')).toBeNull();
    expect(parseBuildings(BUILDING)).toEqual([{ use: 'Residencial', condition: 'En uso', year: 1965, floorsAbove: 6, floorsBelow: null, dwellings: 10, units: 12, area: 1450 }]);
  });

  it('respuesta de error del Catastro (límite de peticiones por hora)', () => {
    expect(catastroErrorText('<error type="X 6 - 1.2.3.4 "> Peticion denegada. Ha superado el limite de peticiones por hora.</error>')).toMatch(/limitado las consultas/);
    expect(catastroErrorText('<error type="X">Servicio en mantenimiento</error>')).toBe('Servicio en mantenimiento');
    expect(catastroErrorText('<html>Forbidden</html>')).toBeNull();
  });
});
