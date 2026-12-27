/** Hands a text file to the user: a download on the web, the share sheet inside the Android app. */
export function saveFile(filename, text, type) {
  if (window.CronoAndroid) {
    if (!window.CronoAndroid.share(filename, text, type.split(';')[0])) throw new Error('The phone could not share that file.');
    return;
  }
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
