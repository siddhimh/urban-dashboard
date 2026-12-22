// Thumbnail photo for the building card: real Street View imagery when
// available, otherwise whatever fallback the parent passes (the line
// icon). Fetch is per-building and cached in utils/building-photo.

import { useEffect, useState } from "react";
import { getStreetViewPhoto, hasPhotoKey } from "../../utils/building-photo";

function BuildingPhoto({ lat, lng, alt = "Building photo", fallback = null }) {
  const [url, setUrl] = useState(null);

  useEffect(() => {
    let cancelled = false;
    setUrl(null);
    if (!hasPhotoKey()) return undefined;
    getStreetViewPhoto(Number(lat), Number(lng)).then((u) => {
      if (!cancelled) setUrl(u);
    });
    return () => {
      cancelled = true;
    };
  }, [lat, lng]);

  if (!url) return fallback;
  return <img className="street-card-photo" src={url} alt={alt} />;
}

export default BuildingPhoto;
