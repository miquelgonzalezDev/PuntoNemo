land = readgeotable("landareas.shp");

lat0 = 41.56;
lon0 = 5.6972;
r = 1;
[lat,lon] = scircle1(lat0,lon0,r);

figure
geoplot(lat, lon, 'LineWidth', 2, 'DisplayName', 'Circular Region');
hold on

geoplot(land,'DisplayName', 'Land Areas');
[xq,yq] = meshgrid(min(lat):1:max(lat),min(lon):1:max(lon));
