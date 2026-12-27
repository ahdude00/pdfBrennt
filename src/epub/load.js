// Parts of this tool load when they are needed. That fails without a connection, and also when a
// new version was published while the page was open, because the old files are gone then.
export const notLoaded = "Dönüştürme dosyaları yüklenemedi. İnternet bağlantınızı kontrol edin, ardından sayfayı yenileyip yeniden deneyin.";

export const loadPart = part => part.catch(cause => { throw new Error(notLoaded, { cause }); });
