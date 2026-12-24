window.restartEdgeFlash = () => {
  document.body.classList.remove("active");
  void document.body.offsetWidth;
  document.body.classList.add("active");
};
