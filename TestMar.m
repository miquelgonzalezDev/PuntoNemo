land = readgeotable("landareas.shp");

lat0 = 41.56;
lon0 = 5.6972;
r = 3;
[lat,lon] = scircle1(lat0,lon0,r);

figure
geoplot(lat, lon, 'LineWidth', 2, 'DisplayName', 'Circular Region');
hold on

geoplot(land,'DisplayName', 'Land Areas');
[xq,yq] = meshgrid(min(lat):1:max(lat),min(lon):1:max(lon));
done = false;
for i=1:size(xq,1)
    for j=1:size(xq,2)

    if landmask(xq(i,j),yq(i,j)) == 1
        disp(xq(i,j))
        disp(yq(i,j))
        disp("Tierra")
        j
        done = true; 

    end
    
    if done == true
        break;
    end
    end
if done == true
   break;
end
end


