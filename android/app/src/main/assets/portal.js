(() => {
  if (window.top !== window || location.pathname !== '/mobile-shell/index.html') return;
  window.addEventListener('message', event => {
    if (event.data !== 'matdaan-native' || !event.ports.length) return;
    const port = event.ports[0];
    const send = (action, fields = {}) => port.postMessage(JSON.stringify({action, ...fields}));
    const shareImage=document.getElementById('slip-whatsapp');
    if(shareImage) shareImage.onclick=async()=>{
      try {
        const blob=await slipBlob();
        const reader=new FileReader();
        reader.onload=()=>send('sharePng',{data:reader.result.split(',')[1]});
        reader.readAsDataURL(blob);
      } catch { document.getElementById('slip-status').textContent='Could not prepare the image. Please retry.'; }
    };
    const files = new Map();
    const createUrl = URL.createObjectURL.bind(URL);
    const revokeUrl = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = blob => {
      const url = createUrl(blob);
      if (blob instanceof Blob) files.set(url,blob);
      return url;
    };
    URL.revokeObjectURL = url => { files.delete(url); revokeUrl(url); };
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (!this.download || !this.href.startsWith('blob:' + location.origin + '/')) return click.call(this);
      const action = this.download.endsWith('.png') ? 'png' : this.download.endsWith('.csv') ? 'csv' : '';
      if (!action) return click.call(this);
      Promise.resolve(files.get(this.href)).then(blob => {
        if (blob.size > 5000000) throw Error();
        const reader = new FileReader();
        reader.onload = () => send(action, {data:reader.result.split(',')[1]});
        reader.readAsDataURL(blob);
      }).catch(() => alert('Could not prepare the file. Please retry.'));
    };
    window.print = () => send('print');
    const open = window.open;
    window.open = (url, ...args) => {
      const dest = new URL(url, location.href);
      if (dest.origin === 'https://wa.me') {
        if (dest.pathname === '/') send('share', {text:dest.searchParams.get('text') || ''});
        else location.assign(dest.href);
        return null;
      }
      return open.call(window,url,...args);
    };
  }, {once:true});
})();
